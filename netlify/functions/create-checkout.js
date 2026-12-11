// netlify/functions/create-checkout.js
// ─────────────────────────────────────────────
// Runs on Netlify's servers — your Stripe secret
// key is NEVER exposed to the browser.
//
// items format: { menuItemId: [ {name, price, label, milk, addons}, ... ] }
// Each array entry is one individually-configured drink (own name/milk/addons).
// ─────────────────────────────────────────────

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { loadOrder, SUPABASE_URL, headers } = require('../lib/orders');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { order_id, return_path } = JSON.parse(event.body || '{}');

    // SECURED: everything charged comes from the saved order (priced server-side by create-order) and the
    // addons table — never from the request. Only unpaid pay-online orders without a session can check out.
    const order = await loadOrder(order_id);
    if (!order || order.payment_method !== 'pay_now' || order.status !== 'pending' || order.stripe_session) {
      return { statusCode: 409, body: JSON.stringify({ error: 'This order can no longer be paid online — please start a new order.' }) };
    }
    const items = order.items || {};
    const customer_email = order.email;
    const event_name = order.event_name;
    const addonRows = await (await fetch(`${SUPABASE_URL}/rest/v1/addons?type=eq.syrup&select=name,price_cents`, { headers: headers() })).json();
    const addonPrices = Object.fromEntries((Array.isArray(addonRows) ? addonRows : []).map(a => [a.name, a.price_cents || 0]));

    // return_path lets a caller (like Counter Mode) send the operator back
    // to its own page after payment instead of the customer-facing
    // confirmation screen. Defaults to the normal flow when omitted.
    const safeReturn = /^[a-z0-9-]+\.html$/i.test(return_path || '') ? return_path : null;
    const successPath = safeReturn ? `${safeReturn}?order_id=${order.id}&session_id={CHECKOUT_SESSION_ID}&paid=1` : `confirmation.html?order_id=${order.id}&session_id={CHECKOUT_SESSION_ID}`;
    const cancelPath   = safeReturn ? `${safeReturn}?cancelled=1` : `order.html`;

    const lineItems = [];

    // Flatten every individual drink across every menu item into its own Stripe line item,
    // so the receipt reflects exactly what was configured (name, milk, add-ons).
    Object.values(items).forEach(drinkArray => {
      (Array.isArray(drinkArray) ? drinkArray : []).forEach(drink => {
        const extras = [drink.milk, ...(drink.addons || [])].filter(Boolean).join(', ');
        lineItems.push({
          price_data: {
            currency: 'usd',
            product_data: {
              name: `${drink.name}${drink.label ? ` (${drink.label})` : ''}`,
              description: extras
                ? `${extras} — Distinct. Coffee Co. — ${event_name}`
                : `Distinct. Coffee Co. — ${event_name}`,
            },
            unit_amount: drink.price,
          },
          quantity: 1,
        });

        // Each add-on the customer picked for this specific drink becomes its own line
        (drink.addons || []).forEach(addonName => {
          if (addonPrices[addonName]) {
            lineItems.push({
              price_data: {
                currency: 'usd',
                product_data: { name: `${addonName} (for ${drink.label || drink.name})` },
                unit_amount: addonPrices[addonName],
              },
              quantity: 1,
            });
          }
        });
      });
    });

    // Florida sales tax, as calculated and saved by create-order (added on top unless prices include it)
    if (order.tax_cents > 0 && !order.tax_included) {
      lineItems.push({
        price_data: {
          currency: 'usd',
          product_data: { name: `Sales tax (${Number(order.tax_rate)}%${order.tax_county ? ' · ' + order.tax_county + ' County' : ''})` },
          unit_amount: order.tax_cents,
        },
        quantity: 1,
      });
    }

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      // Stripe rejects an empty-string customer_email outright, so only
      // include it when the customer actually provided one — live/walk-up
      // orders can legitimately have no contact info at all.
      ...(customer_email ? { customer_email } : {}),
      line_items: lineItems,
      metadata: { order_id: order.id },
      success_url: `${process.env.SITE_URL}/${successPath}`,
      cancel_url:  `${process.env.SITE_URL}/${cancelPath}`,
    });

    return {
      statusCode: 200,
      body: JSON.stringify({ url: session.url, session_id: session.id }),
    };

  } catch (err) {
    console.error('Stripe error:', err);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Could not start checkout — please try again.' }),
    };
  }
};
