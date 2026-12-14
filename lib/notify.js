// Delivery of the gift card email. NOT WIRED to Emarsys yet.
// Until it is, the order webhook issues codes and logs them; CS can see them in the portal
// (search by order number) and send them on. Replace the body of sendGiftCardEmail with an
// Emarsys external event / transactional call once a template exists.
import { display } from './codes.js';

export async function sendGiftCardEmail({ to, cards, orderRef }) {
  console.log(
    JSON.stringify({
      msg: 'gift card email not sent (Emarsys not wired)',
      to,
      orderRef,
      cards: cards.map((c) => ({ code_tail: display(c.code).slice(-4), value_pence: c.value_pence })),
    }),
  );
  return { sent: false };
}
