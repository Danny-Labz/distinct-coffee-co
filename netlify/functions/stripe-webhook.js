// netlify/functions/stripe-webhook.js
// Stripe calls this automatically when a payment succeeds.
// It updates the matching order in Supabase to status: 'paid',
// and sends the order confirmation email exactly once — right here,
// server-side, triggered only by a real confirmed payment. This is
// deliberately NOT done in the browser (order.html), because the
// browser flow can be re-triggered if a customer backs out and
// retries, which would otherwise send duplicate emails with
// duplicate PINs for what should be a single order.

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const SUPABASE_URL      = 'https://qjsitqvfimwiuoojsoge.supabase.co';
// Service key (server-only env var): orders aren't readable/updatable with the public key under RLS.
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

exports.handler = async (event) => {
  const sig = event.headers['stripe-signature'];
  let stripeEvent;

  try {
    stripeEvent = stripe.webhooks.constructEvent(
      event.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return { statusCode: 400, body: `Webhook Error: ${err.message}` };
  }

  if (stripeEvent.type === 'checkout.session.completed') {
    const session = stripeEvent.data.object;
    const orderId = session.metadata?.order_id;

    if (orderId) {
      try {
        // 1. Fetch the order first, so we know its current status
        const getRes = await fetch(
          `${SUPABASE_URL}/rest/v1/orders?id=eq.${orderId}&select=*`,
          {
            headers: {
              'apikey': SUPABASE_SERVICE_KEY,
              'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
            },
          }
        );
        const orders = await getRes.json();
        const order = orders && orders[0];

        if (!order) {
          console.warn(`Order ${orderId} not found — skipping.`);
          return { statusCode: 200, body: JSON.stringify({ received: true }) };
        }

        // 2. Idempotency guard — if this order is already marked paid,
        // Stripe is retrying a webhook delivery for an event we already
        // processed. Skip the email so we never send it twice.
        if (order.status === 'paid') {
          console.log(`Order ${orderId} already marked paid — skipping duplicate email.`);
          return { statusCode: 200, body: JSON.stringify({ received: true, duplicate: true }) };
        }

        // 3. Mark as paid
        await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${orderId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_SERVICE_KEY,
            'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
          },
          body: JSON.stringify({
            status: 'paid',
            stripe_session: session.id,
          }),
        });
        console.log(`Order ${orderId} marked as paid.`);

        // 4–6. Confirmation email, SMS (if consented) and loyalty punches (if opted in).
        // Each function takes only the order id, re-reads the order itself and runs at most once per order.
        const siteUrl = process.env.SITE_URL || 'https://distinctcoffeeco.com';
        const call = (fn, body) => fetch(`${siteUrl}/.netlify/functions/${fn}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }).catch(e => console.error(`${fn} failed:`, e));
        await Promise.all([
          call('send-notification', { type: 'order', order_id: orderId }),
          order.phone && order.sms_consent ? call('send-sms', { order_id: orderId }) : null,
          order.loyalty_optin ? call('process-loyalty', { order_id: orderId }) : null,
        ]);
        console.log(`Confirmations triggered for order ${orderId}.`);

      } catch (err) {
        console.error('Failed to process paid order:', err);
      }
    }
  }

  return { statusCode: 200, body: JSON.stringify({ received: true }) };
};
