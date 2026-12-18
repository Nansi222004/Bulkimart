import ProductGstBreakdown from '../../../components/finance/ProductGstBreakdown';
import React from 'react';
import { paymentSummary } from '../utils/paymentSummary';
import { formatCurrency } from '../utils/helpers';
import { CartIcon, CartSection, CartTotalRow } from './CartUI';
import './BasketGroups.css';

export const channelLabel = group => group.salesChannel === 'wholesale' ? 'Wholesale (B2B)' : group.channel === 'grocery' ? 'Quick Commerce' : 'E-Commerce';
export const basketMoney = value => value == null ? 'Unavailable' : formatCurrency(value);

/** Easy Returns choice on a basket line; switching asks the server to re-price the line. */
export function ReturnOptionControl({ item, busy, onChange }) {
  if (!item.returnOption) return null;
  const easy = item.returnOption === 'EASY_RETURN';
  const charge = item.easyReturnsOffer?.extraCharge ?? item.returnExtraCharge ?? 0;
  if (!onChange) {
    return <p className={`basket-return ${easy ? 'is-easy' : 'is-no'}`}>{easy ? `Easy Returns · +${basketMoney(item.returnExtraCharge)} per unit` : 'No Easy Returns · only wrong, damaged or defective items can be returned'}</p>;
  }
  return <div className="basket-return-switch" role="radiogroup" aria-label={`Return option for ${item.name}`}>
    <button type="button" role="radio" aria-checked={easy} className={easy ? 'is-easy is-active' : 'is-easy'} disabled={busy || easy} onClick={() => onChange(item, 'EASY_RETURN')}>Easy Returns (+{basketMoney(charge)})</button>
    <button type="button" role="radio" aria-checked={!easy} className={!easy ? 'is-no is-active' : 'is-no'} disabled={busy || !easy} onClick={() => onChange(item, 'NO_EASY_RETURN')}>No Easy Returns</button>
    <small>{easy ? `Return for any reason within ${item.easyReturnsOffer?.windowDays ?? item.returnEligibilityDays ?? ''} days` : 'Only wrong, damaged or defective items can be returned'}</small>
  </div>;
}

// removeUnavailableOnly: Checkout shows Remove only on items that cannot be ordered, so they can be cleared there.
export function BasketItem({ item, group, busy, onQuantity, onRemove, onMessage, onWishlist, onReturnOption, showStock = true, removeUnavailableOnly = false }) {
  const wholesale = group.salesChannel === 'wholesale';
  const minimum = wholesale ? item.wholesaleSnapshot?.minimumQuantity : 1;
  const increment = wholesale ? item.wholesaleSnapshot?.quantityIncrement : 1;
  const maximum = Math.min(item.stock ?? 0, wholesale ? 100000 : 20);
  const editable = onQuantity && item.available !== false && minimum && increment && item.fulfillmentType !== 'digital';
  return <article className="basket-item" data-channel={wholesale ? 'wholesale' : group.channel}>
    <div className="basket-item-image">{item.image ? <img src={typeof item.image === 'string' ? item.image : item.image.url} alt="" loading="lazy" /> : <CartIcon size={28} />}</div>
    <div className="basket-item-info">
      <h3>{item.name}</h3>
      <p>{item.variantName}{item.variantAttributes?.map(attr => ` · ${attr.name}: ${attr.value}`).join('')}</p>
      <p>{group.seller?.name || 'Store unavailable'} · {channelLabel(group)}</p>
      <p>{basketMoney(item.price)} per {item.unitSnapshot || 'unit'} · {item.qty} {Number(item.qty) === 1 ? 'unit' : 'units'}</p>
      {item.fulfillmentType === 'digital' ? <p>Digital delivery · one licence</p> : item.available === false ? <p role="alert" style={{ color: '#b91c1c' }}>{item.unavailableReason || 'Unavailable — review or remove this item'}</p> : showStock && <p>Stock: {item.stock}</p>}
      {item.priceChanged && <p role="status">Price changed. Review the current price before checkout.</p>}
      {!wholesale && <ReturnOptionControl item={item} busy={busy} onChange={onReturnOption ? (line, option) => onReturnOption(line, group, option) : undefined} />}
      {wholesale && item.wholesaleSnapshot && (() => {
        // Only terms that tell the shopper something: a minimum of 1, steps of
        // 1 or a tier that starts at the minimum are the defaults, not news.
        const tier = item.wholesaleSnapshot.tierMinimumQuantity;
        const terms = [minimum > 1 && `Min order ${minimum}`, increment > 1 && `Steps of ${increment}`, tier > minimum && `Bulk price from ${tier} units`].filter(Boolean);
        return terms.length ? <p>{terms.join(' · ')}</p> : null;
      })()}
      {editable && <div className="basket-quantity">
        <button type="button" aria-label={`Decrease ${item.name}`} disabled={busy || item.qty - increment < minimum} onClick={() => onQuantity(item, group, item.qty - increment)}>−</button>
        <label><span className="visually-hidden">Quantity for {item.name}</span><input aria-label={`Quantity for ${item.name}`} type="number" inputMode="numeric" min={minimum} max={maximum} step={increment} key={item.qty} defaultValue={item.qty} disabled={busy} onInput={event => event.target.setCustomValidity('')} onBlur={event => {
          const input = event.target;
          const quantity = Number(input.value);
          const valid = Number.isSafeInteger(quantity) && quantity >= minimum && quantity <= maximum && (quantity - minimum) % increment === 0;
          input.value = item.qty;
          if (valid && quantity !== item.qty) onQuantity(item, group, quantity);
          else if (!valid) { input.setCustomValidity?.(`Choose ${minimum} to ${maximum} units in increments of ${increment}.`); input.reportValidity?.(); }
        }} /></label>
        <button type="button" aria-label={`Increase ${item.name}`} disabled={busy || item.qty + increment > maximum} onClick={() => onQuantity(item, group, item.qty + increment)}>+</button>
      </div>}
      {onMessage && !wholesale && <details><summary>Seller instructions</summary><textarea aria-label={`Instructions for ${item.name}`} defaultValue={item.additionalMessage || ''} maxLength={500} disabled={busy} onBlur={event => { if (event.target.value !== (item.additionalMessage || '')) onMessage(item, event.target.value); }} /></details>}
      {onWishlist && !wholesale && <button type="button" className="basket-link" disabled={busy} onClick={() => onWishlist(item, group)}>Move to Wishlist</button>}
    </div>
    <div className="basket-item-actions"><strong>{basketMoney(item.lineTotal)}</strong>{onRemove && (!removeUnavailableOnly || item.available === false) && <button type="button" className="cart-secondary-btn" aria-label={`Remove ${item.name}`} disabled={busy} onClick={() => onRemove(item, group)}>Remove</button>}</div>
  </article>;
}

export function BasketGroups({ groups, busy, onMode, showTotals = true, ...actions }) {
  return <div className="basket-groups">{groups.map(group => <CartSection key={group.key} title={`${channelLabel(group)} · ${group.seller?.name || 'Store unavailable'}`}>
    <p className="basket-note">{group.fulfillmentType === 'digital' ? 'Digital delivery' : group.channel === 'grocery' ? 'Quick Commerce delivery' : group.deliveryMode === 'same_day' ? 'Same-Day delivery' : 'Regular delivery'}{group.salesChannel === 'wholesale' ? ' · Wholesale prices' : ''}</p>
    {group.items.map(item => <BasketItem key={item.itemId} item={item} group={group} busy={busy} {...actions} />)}
    {onMode && group.salesChannel !== 'wholesale' && group.fulfillmentType !== 'digital' && group.channel === 'ecommerce' && group.sameDayOption?.available && <div className="basket-delivery" role="group" aria-label={`Delivery for ${group.seller?.name}`}>
      {['scheduled', 'same_day'].map(mode => <button key={mode} type="button" className="cart-secondary-btn" aria-pressed={group.deliveryMode === mode} disabled={busy} onClick={() => onMode(group, mode)}>{mode === 'same_day' ? 'Same-Day' : 'Scheduled'}</button>)}
    </div>}
    {showTotals && group.total != null && <div className="basket-group-totals"><CartTotalRow label="Items" value={basketMoney(group.subtotal)} /><CartTotalRow label="Delivery" value={basketMoney(group.deliveryCharge)} /><CartTotalRow label="Group total" value={basketMoney(group.total)} strong /></div>}
  </CartSection>)}</div>;
}

export function BasketSummary({ data }) {
  const summary = paymentSummary(data?.totals);
  const { deliveryCharge } = summary;
  return <CartSection title="Order summary">{data?.totals ? <>
    <CartTotalRow label="Items Subtotal" value={basketMoney(summary.subtotal)} />
    <ProductGstBreakdown tax={summary.productTax} subtotalIncludesAddedGst={false} />
    <CartTotalRow label="Delivery Charges" value={deliveryCharge === 0 ? <span style={{ color: '#16a34a', fontWeight: 700 }}>FREE</span> : basketMoney(deliveryCharge)} />
    {summary.sameDayPremium > 0 && <CartTotalRow label="Same-Day Delivery Premium" value={basketMoney(summary.sameDayPremium)} />}
    {summary.couponDiscount > 0 && <CartTotalRow label="Coupon Discount" value={`−${basketMoney(summary.couponDiscount)}`} />}
    <CartTotalRow label="Grand Total" value={basketMoney(summary.totalAmount)} strong />
    {summary.codFeeQuote > 0 && <p className="basket-note">Cash on Delivery adds {basketMoney(summary.codFeeQuote)} {summary.codFeeLabel}. No extra charge for online payment.</p>}
  </> : <p className="basket-note">Please resolve unavailable items before checkout.</p>}</CartSection>;
}
