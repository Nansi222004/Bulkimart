import { bulkSelectable, canBulkAccept, canBulkPrepare, canPick, describeBulkResult, selectAllOrders } from '../src/utils/bulkOrders';
import { isReadyToShip, matchesOrderTab } from '../src/utils/orderAmounts';

// Shop All bulk order processing in the seller app (same rules as the web toolbar; the server re-checks every order).
const order = (id, extra = {}) => ({ _id: id, orderNo: `BKM-${id}`, channel: 'ecommerce', status: 'placed', vendorDecision: { status: 'pending' }, permittedActions: [{ to: 'confirmed' }], ...extra });
const accepted = (id, extra = {}) => order(id, { status: 'confirmed', vendorDecision: { status: 'accepted' }, permittedActions: [{ to: 'preparing' }], ...extra });

describe('bulk order selection', () => {
  test('only Shop All orders with an available action are selectable', () => {
    expect(canBulkAccept(order('a'))).toBe(true);
    expect(canBulkPrepare(accepted('b'))).toBe(true);
    expect(canPick(accepted('b'))).toBe(true);
    expect(canPick(accepted('c', { deliveryMethod: 'fbb' }))).toBe(false);
    expect(bulkSelectable(order('d', { permittedActions: [] }))).toBe(false); // unpaid / FBB: no actions from the server
    expect(bulkSelectable(order('e', { channel: 'grocery' }))).toBe(false); // Quick Commerce stays one by one
  });

  test('"Select all" adds every selectable order shown, keeps earlier picks and skips the rest', () => {
    const shown = [order('1'), accepted('2'), order('3', { permittedActions: [] })];
    expect(selectAllOrders(shown, ['9'])).toEqual(['9', '1', '2']);
  });

  test('the result lists accepted and not-changed orders with reasons', () => {
    expect(describeBulkResult({ requested: 3, succeeded: [{}, {}], failed: [{ orderNo: 'BKM-3', reason: 'Payment must be verified before seller processing' }] }, 'accepted'))
      .toBe('2 of 3 orders accepted.\n\nNot changed:\n• BKM-3: Payment must be verified before seller processing');
    expect(describeBulkResult({ requested: 1, succeeded: [{}], failed: [] }, 'accepted')).toBe('1 of 1 order accepted.');
  });
});

describe('order stage tabs', () => {
  test('New → Accepted → Preparing → Ready to ship → Shipped', () => {
    expect(matchesOrderTab({ status: 'placed' }, 'placed')).toBe(true);
    expect(matchesOrderTab({ status: 'confirmed' }, 'confirmed')).toBe(true);
    expect(matchesOrderTab({ status: 'preparing' }, 'preparing')).toBe(true);
    const packed = { status: 'preparing', shiprocket: { awb: 'AWB1' } };
    expect(isReadyToShip(packed)).toBe(true);
    expect(matchesOrderTab(packed, 'ready')).toBe(true);
    expect(matchesOrderTab(packed, 'preparing')).toBe(false);
    expect(matchesOrderTab({ status: 'out_for_delivery' }, 'dispatched')).toBe(true);
  });
});
