import React, { useState } from 'react';
import { Linking, ToastAndroid } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import KeyValueRow from '../../components/KeyValueRow';
import { InlineNotice } from '../../components/StateViews';
import { useAuth } from '../../context/AuthContext';
import usePinnedAddress, { readableAddress } from '../../hooks/usePinnedAddress';
import { forwardGeocode, reverseGeocode, saveStoreLocation } from '../../services/settings.api';
import { LocationError, currentPosition } from '../../utils/location';
import { type } from '../../theme';
import { showAlert } from '../../components/AppDialog';

// Native counterpart of the web ProfileTab "Update Location": one GPS fix → confirm → PUT { lat, lng }.
// A map picker is not built (it needs a maps SDK and key); the pin always comes from the device location.

// A pin further than this from the typed store address is most likely taken away from the store (at home or an
// office): riders would be sent there and say "arrived" at the wrong place. The seller is warned before saving.
const FAR_KM = 2;

function kmBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/**
 * Whether the new pin matches the store's typed address: { far: true, km } when the address is found more than
 * FAR_KM away, { far: true, pincode } when the address cannot be found but the pin's pincode differs from the
 * typed one, otherwise { far: false }. A failed lookup never blocks saving.
 */
async function checkAgainstAddress(fix, store, typedAddress, pinAddress) {
  if (typedAddress) {
    try {
      const hit = await forwardGeocode(typedAddress);
      if (Number.isFinite(hit?.lat) && Number.isFinite(hit?.lng)) {
        const km = kmBetween(fix, hit);
        return km > FAR_KM ? { far: true, km } : { far: false };
      }
    } catch { /* address not found: compare pincodes below */ }
  }
  const typedPin = String(store.pincode || '').trim(), pinPin = String(pinAddress?.pincode || '').trim();
  return typedPin && pinPin && typedPin !== pinPin ? { far: true, pincode: pinPin } : { far: false };
}
export default function StoreLocationScreen() {
  const { seller, refreshSeller } = useAuth();
  const store = seller?.storeDetails || {};
  const [fix, setFix] = useState(null);
  const [address, setAddress] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // null = still checking (or no fix), otherwise checkAgainstAddress's answer.
  const [check, setCheck] = useState(null);
  const hasPin = Number.isFinite(store.lat) && Number.isFinite(store.lng);
  const pinned = usePinnedAddress(store.lat, store.lng);
  const typedAddress = [store.address, store.city, store.state, store.pincode].filter(Boolean).join(', ');

  const locate = async () => {
    setBusy('locate'); setError(''); setAddress(null); setCheck(null);
    try {
      const position = await currentPosition();
      setFix(position);
      const found = await reverseGeocode(position).catch(() => null);
      setAddress(found || false); // false = lookup failed
      setCheck(await checkAgainstAddress(position, store, typedAddress, found));
    } catch (e) { setError(e instanceof LocationError ? e.message : 'Could not get your location.'); }
    finally { setBusy(''); }
  };

  const farText = !check?.far ? '' : check.km != null
    ? `This spot is about ${check.km < 10 ? check.km.toFixed(1) : Math.round(check.km)} km from your store address (${typedAddress}).`
    : `This spot is in pincode ${check.pincode}, but your store address is in ${store.pincode}.`;
  const save = () => showAlert(check?.far ? 'Are you at your store?' : 'Pin store here?', check?.far
    ? `${farText} Riders and customers will be sent to this pin. Save it only if you are standing at the store right now.`
    : 'Customers and riders will use this point to find your store.', [
    { text: 'Cancel', style: 'cancel' },
    { text: check?.far ? 'Save anyway' : 'Save pin', ...(check?.far ? { style: 'destructive' } : {}), onPress: async () => {
      setBusy('save'); setError('');
      try {
        await saveStoreLocation(fix);
        await refreshSeller();
        setFix(null); setAddress(null); setCheck(null);
        ToastAndroid.show('Store location pinned.', ToastAndroid.SHORT);
      } catch (e) { setError(e.status === 409 ? 'Your profile changed elsewhere. It has been refreshed; please try again.' : e.message || 'Could not update location'); }
      finally { setBusy(''); }
    } },
  ]);

  return (
    <Screen>
      <Card title="Current store pin">
        {hasPin ? (
          <>
            <Text style={type.label}>Pinned at</Text>
            <Text style={type.body} selectable>{pinned.loading ? 'Finding address…' : pinned.text || typedAddress || 'Pinned on the map'}</Text>
            <AppButton small variant="outline" title="Open in maps" onPress={() => Linking.openURL(`geo:${store.lat},${store.lng}?q=${store.lat},${store.lng}`)} />
          </>
        ) : <Text style={type.body}>No location pin yet. Your typed address and pincode are used until you pin the store.</Text>}
        <KeyValueRow label="Address on file" value={typedAddress || '—'} />
      </Card>

      <Card title="Update pin">
        <Text style={type.small}>Stand at your store and use your phone's location. Quick Commerce uses this pin to show your store to nearby customers and riders.</Text>
        <AppButton title="Use my current location" variant="outline" loading={busy === 'locate'} disabled={!!busy} onPress={locate} />
        {fix ? (
          <>
            <Text style={type.label}>New location</Text>
            <Text style={type.body} selectable>{address === null ? 'Finding address…' : (address && readableAddress(address)) || 'Address could not be found. You can still save this pin.'}</Text>
            {Number.isFinite(fix.accuracy) ? <KeyValueRow label="Accuracy" value={`± ${Math.round(fix.accuracy)} m`} /> : null}
            {Number.isFinite(fix.accuracy) && fix.accuracy > 100 ? <InlineNotice tone="warning">The location is not precise (over 100 m). Move outdoors or near a window and try again for a better pin.</InlineNotice> : null}
            {check === null ? <Text style={type.small}>Checking this spot against your store address…</Text> : null}
            {check?.far ? <InlineNotice tone="error">{farText} Riders will be sent to this pin, not to the typed address. Pin the store only while you are standing at it.</InlineNotice> : null}
            <AppButton title="Save this pin" variant="accent" loading={busy === 'save'} disabled={!!busy || check === null} onPress={save} />
          </>
        ) : null}
        {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
        <Text style={type.small}>Saving the pin does not change your typed address. Edit the address in Profile or Pickup registration.</Text>
      </Card>
    </Screen>
  );
}
