import { buildCreateFormData, buildUpdateFormData, emptyForm, formFromProduct } from '../src/utils/productForm';
import {
  currentDeliveryMethod, deliveryMethodChangeable, describeSkipped, registrationDeliveryIssues, selectAllShown, startOnboardingBody,
} from '../src/utils/deliveryMethod';
import { sectionIssues } from '../src/utils/onboardingValidation';
jest.mock('../src/services/apiClient', () => ({ api: {} }));
import { describeFbbRates } from '../src/services/fbb.api';

// FormData entries as { field: [values] }, whatever FormData implementation the preset provides.
const fields = (fd) => {
  const parts = fd.getParts ? fd.getParts().map((p) => [p.fieldName, p.string]) : [...fd.entries()];
  return parts.reduce((out, [k, v]) => ({ ...out, [k]: [...(out[k] || []), v] }), {});
};
const product = (extra = {}) => ({ _id: 'p1', type: 'ecommerce', name: 'Lamp', category: 'c1', variants: [{ _id: 'v1', name: 'Default', price: 100, mrp: 100, stock: 3 }], ...extra });

describe('the product form never sends a delivery method (the server applies the registered default)', () => {
  test('create sends no deliveryMethod, whatever the form shows', () => {
    for (const deliveryMethod of ['easy_ship', 'self_delivery', 'fbb']) {
      const form = { ...emptyForm(), name: 'Lamp', categoryId: 'c1', deliveryMethod };
      expect(fields(buildCreateFormData(form, 'ecommerce', [])).deliveryMethod).toBeUndefined();
    }
  });

  test('edit sends no deliveryMethod, even if the form value differs from the saved one', () => {
    const legacy = formFromProduct(product());
    expect([legacy.deliveryMethod, legacy.savedDeliveryMethod]).toEqual(['easy_ship', 'easy_ship']);
    expect(fields(buildUpdateFormData({ ...legacy, deliveryMethod: 'self_delivery' }, 'ecommerce', [])).deliveryMethod).toBeUndefined();
    const fbb = formFromProduct(product({ deliveryMethod: 'fbb' }));
    expect(fields(buildUpdateFormData({ ...fbb, deliveryMethod: 'easy_ship' }, 'ecommerce', [])).deliveryMethod).toBeUndefined();
  });

  test('an FBB default sends the accepted charge version on create (Shop All only); other defaults never do', () => {
    const form = { ...emptyForm(), name: 'Lamp', categoryId: 'c1', deliveryMethod: 'fbb', fbbChargeVersion: 3 };
    expect(fields(buildCreateFormData(form, 'ecommerce', []))).toMatchObject({ fbbChargeVersion: ['3'] });
    expect(fields(buildCreateFormData({ ...form, deliveryMethod: 'self_delivery' }, 'ecommerce', [])).fbbChargeVersion).toBeUndefined();
    expect(fields(buildCreateFormData(form, 'grocery', [])).fbbChargeVersion).toBeUndefined();
    expect(fields(buildCreateFormData({ ...form, fbbChargeVersion: undefined }, 'ecommerce', [])).fbbChargeVersion).toBeUndefined();
  });

  test('the charges shown for FBB name each rate and its basis', () => {
    const text = describeFbbRates({ current: { version: 1, storage: { amount: 1, basis: 'per_unit' }, packaging: { amount: 4, basis: 'per_order' }, fulfillment: { amount: 2.5, basis: 'per_unit' } }, taxNote: 'Tax not yet decided.' });
    expect(text).toContain('Storage: ₹1.00 per unit');
    expect(text).toContain('Packaging: ₹4.00 per order');
    expect(text).toContain('Fulfilment: ₹2.50 per unit');
    expect(describeFbbRates(null)).toMatch(/No FBB charges/);
  });
});

describe('registration: default delivery method', () => {
  test('Shop All needs exactly one method; FBB needs the charges accepted; Quick Commerce needs none', () => {
    expect(registrationDeliveryIssues(['ecommerce'], {})).toEqual(['Choose your default delivery method for Shop All products.']);
    expect(registrationDeliveryIssues(['ecommerce', 'grocery'], { method: 'fbb' })).toEqual(['Accept the Fulfilled by Bulkimart charges to choose FBB.']);
    expect(registrationDeliveryIssues(['ecommerce'], { method: 'fbb', fbbChargesAccepted: true })).toEqual([]);
    expect(registrationDeliveryIssues(['ecommerce'], { method: 'self_delivery' })).toEqual([]);
    expect(registrationDeliveryIssues(['grocery'], {})).toEqual([]);
    expect(sectionIssues('channels', { channels: ['ecommerce'], deliveryChoice: { method: 'easy_ship' } })).toEqual([]);
    expect(sectionIssues('channels', { channels: ['ecommerce'], deliveryChoice: {} })).toHaveLength(1);
  });

  test('the start request carries the method only for Shop All, with FBB acceptance', () => {
    expect(startOnboardingBody(['ecommerce'], { method: 'self_delivery' })).toEqual({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'self_delivery' });
    expect(startOnboardingBody(['ecommerce'], { method: 'fbb', fbbChargesAccepted: true })).toEqual({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'fbb', fbbChargesAccepted: true });
    expect(startOnboardingBody(['grocery'], { method: 'fbb', fbbChargesAccepted: true })).toEqual({ salesChannels: ['grocery'] });
  });
});

describe('product list: change delivery method', () => {
  const list = [
    product({ _id: 'a' }), product({ _id: 'b', deliveryMethod: 'self_delivery' }), product({ _id: 'c', deliveryMethod: 'fbb' }),
    product({ _id: 'd', fulfillmentType: 'digital' }), product({ _id: 'e', type: 'grocery' }), product({ _id: 'f', sellingChannels: ['wholesale'] }),
  ];

  test('only physical Shop All retail products that are not FBB can change; older products read as Easy Ship', () => {
    expect(list.filter(deliveryMethodChangeable).map((p) => p._id)).toEqual(['a', 'b']);
    expect(currentDeliveryMethod(list[0])).toBe('easy_ship');
  });

  test('"select all" adds every changeable product shown, keeping earlier picks, without duplicates', () => {
    expect(selectAllShown(list, ['a'])).toEqual(['a', 'b']);
    expect(selectAllShown(list.slice(2), [])).toEqual([]);
  });

  test('skipped products are listed with their reasons', () => {
    expect(describeSkipped([{ name: 'Lamp', reason: 'Already Self Delivery' }, { reason: 'Product not found in your store' }]))
      .toBe('• Lamp: Already Self Delivery\n• Unknown product: Product not found in your store');
  });
});
