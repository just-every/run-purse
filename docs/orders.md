In **Orders**, find the PO number and choose **Open order**. The status tells you which document is current. An `issued` order can still have all, some or none of its lines outstanding. For a delivery, start at [Receive what arrived](#receive-what-arrived).

## Generate a purchase order

On an approved request, a buyer chooses **Generate purchase order**. Purse allocates the approved lines once, to a numbered order (PO-000001, PO-000002 and so on), with status `prepared`. Generating the order twice can't order the lines twice.

## Download and issue it

Open the order and choose **Download purchase order** for the printable document. Send it to the supplier the way you normally do: Purse sends nothing itself.

Once it's sent, record that under **Record PO issuance**: say how it was issued in **Issuance confirmation / channel** and choose **Record PO issuance**. The status becomes `issued`, and receiving can start.

## Receive what arrived

Check the request revision, **Order lines** and **Receipt history** against the delivery note. Match the line number, item and unit. Only record the goods in this delivery. Leave every other line alone.

1. Under **Record receiving event**, choose the **PO line** and **Event**. The choices depend on the line balance and who can act.
2. Enter the **Quantity** for this event, up to three decimal places. Check **Effective received date** against the day it happened. The recording time stays in history.
3. In **Reason or service milestone**, identify the delivery and explain any difference, for example “Van 2, note B17, one bracket bent”. Choose **Record receiving event** and check the entry number and new balance.

| Event | What to record |
| --- | --- |
| Received | The goods you accepted. Accepted rises and outstanding falls. |
| Rejected | Goods refused on arrival. They stay due. Record the good portion separately as Received. |
| Returned | Goods you accepted and then sent back. Accepted falls and outstanding rises. You can return at most the accepted quantity. |
| Cancelled | Outstanding supply no longer needed. Cancelled rises and outstanding falls. You need both receiving and purchasing authority. |

**Confirm remaining** accepts the entire amount shown for one line in one click. Use the form for a partial delivery. **Receive by barcode** finds a line on this order. Check the match and confirm the quantity separately. Accepting goods releases the matching share of the outstanding commitment on Overview.

## Pick up after an interruption

If a save loses its reply and the entry is still on screen, submit it again **unchanged**. **Already recorded** points to the first entry. If the screen closed or the position changed, choose **Reload order** and check **Receipt history** before typing anything again. Compare the line, quantity, reason, date and entry number with the delivery note. If you're unsure, stop and reconcile with the other operator.

A later delivery needs a fresh entry, even when the quantity is identical. For a counting mistake, use **Correct a recorded receipt** on the current order. Match the original by its entry number, enter the correct total for that delivery and give a reason. A correction to zero can undo an accidental extra receipt if the remaining records allow it. Purse keeps the original and the correction. Use **Returned** only for goods physically sent back.

## Hand over a split delivery

Suppose the PO lists 12 shelving units and 4 brackets. You accept 3 units in the morning and another 3 in the afternoon. A retry of the morning save still leaves just two deliveries. You return 1 of the accepted units. Of the 4 brackets delivered, you accept 3 and reject 1.

| Quantity | Shelving units | Brackets |
| --- | --- | --- |
| Ordered | 12 | 4 |
| Received | 6 | 3 |
| Rejected | 0 | 1 |
| Returned | 1 | 0 |
| Accepted | 5 | 3 |
| Outstanding | 7 | 1 |

Give the next shift the PO number, request revision, receipt numbers and the two outstanding counts. **Accepted** is what you kept after returns and corrections. **Outstanding** is ordered minus accepted, cancelled and locally closed quantities. If 2 shelving units are then cancelled, 5 units and 1 bracket remain due. Check [Overview](/docs/overview) for overdue lines. Receiving events record local evidence and send nothing to the supplier.

## When an order changes

Ask the buyer whether “two fewer” means cancelling outstanding supply or changing the order itself. **Cancelled** leaves **Ordered** unchanged and reduces **Outstanding**. To change the ordered quantity, supplier or cost, amend the request. If the current revision already includes the reduction, do not cancel those units again.

Receiving pauses while an amendment awaits approval and issue. Use the current issued revision for new deliveries. The earlier document and its receipts remain available. Carried quantities already count towards the new balance. If you cannot record a delivery, check **Responsible receiving** for the assigned receiver.

If more is returned than current authority can replace, the return is still recorded and the order shows **Replenishment held for review**: amend the request for new approval, or cancel the outstanding supply.

## Leave the order or close a balance

**Back to orders** leaves the record without changing quantities.

**Close PO balance** is a buyer action for a shortfall the business has agreed to close locally. Choose the line and the agreed quantity. Leaving both blank closes **every outstanding line**. Give a reason and check **Closed** on each affected line. If a receipt or return changed the balance, reload the order and review the new counts first.

**Reopen PO balance** checks current authority and budget. Reopening a local closure does not undo a cancellation. After a [restore into another installation](/docs/backup-and-restore), the earlier decisions remain in the record, but they do not grant authority there. If reopening is refused, leave the counts in place for buyer review.

## Purchase order documents

Before generating a new PO, ask the owner to configure its location in Settings →
PO document profiles: legal name and bill-to logo, bill-to/ship-to details, buyer
contact, shipping terms and purchase conditions. Category-specific profiles may
override the location default. Profile and supplier postal identity are frozen at
conversion. Add line destinations, supplier notes or deposit/prepayment text on
the request when needed. Textual deposit terms do not create a deposit or payment.

The order offers both its existing HTML download and **Download purchase order
PDF**. Both retain the configured content and original terms/certificate; the PDF
also appends and embeds those originals. A quantity amendment shows the numbered
change order and previous/new values.
