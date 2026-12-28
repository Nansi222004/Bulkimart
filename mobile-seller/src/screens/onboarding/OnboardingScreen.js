import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppInput from '../../components/AppInput';
import AppButton from '../../components/AppButton';
import SwitchRow from '../../components/SwitchRow';
import OptionPicker from '../../components/OptionPicker';
import DocumentField from '../../components/DocumentField';
import UploadProgress from '../../components/UploadProgress';
import KeyValueRow from '../../components/KeyValueRow';
import ReferralCodeCard from '../../components/ReferralCodeCard';
import { InlineNotice } from '../../components/StateViews';
import { useAuth } from '../../context/AuthContext';
import { DELIVERY_LABELS, startOnboardingBody } from '../../utils/deliveryMethod';
import { describeFbbRates } from '../../services/fbb.api';
import {
  getGstAssistanceCapabilities, getRegistrationDeliveryMethods, startOnboarding, submitAadhaarStep, submitApplication, submitBankStep,
  submitBusinessStep, submitLegalStep, getJoiningFee,
} from '../../services/onboarding.api';
import JoiningFeeCard from '../../components/JoiningFeeCard';
import { reverseGeocode } from '../../services/settings.api';
import { LocationError, currentPosition } from '../../utils/location';
import { sectionIssues, sellerBankErrors } from '../../utils/onboardingValidation';
import { colors, radius, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';
import { trackEvent } from '../../utils/tracking';

/**
 * Native port of frontend/src/modules/Seller/pages/OnboardingPage.jsx + SellerContext.submitSellerApplication.
 * Shown only for gate 'onboarding' (no seller profile, or status 'none' | 'incomplete').
 * Not reproduced: the web's simulated "Verify Aadhaar" button (a timer with no backend call) and the draggable map
 * pin. "Use my current location" takes one GPS fix, pins the store there and fills the address fields from it;
 * a typed address with pincode is still accepted on its own.
 */
const SECTIONS = [
  { id: 'channels', title: 'Sales channels & delivery' },
  { id: 'identity', title: 'Identity' },
  { id: 'business', title: 'Business profile' },
  { id: 'address', title: 'Store address' },
  { id: 'bank', title: 'Bank details' },
  { id: 'documents', title: 'KYC documents' },
  { id: 'review', title: 'Review & submit' },
];
const CHANNEL_CHOICES = [
  { value: ['ecommerce'], title: 'Shop All (E-Commerce)', hint: 'Ship products across India' },
  { value: ['grocery'], title: 'Quick Commerce', hint: 'Fast local delivery from your store' },
  { value: ['ecommerce', 'grocery'], title: 'Both', hint: 'Sell on both storefronts' },
];
// Server calls, in order. Each section's edits only mark its own call for re-sending.
const STAGES = ['start', 'step1', 'step2', 'step3', 'step4', 'submit'];
const STAGE_LABEL = { start: 'Starting application', step1: 'Business details', step2: 'Aadhaar KYC', step3: 'Bank details', step4: 'Legal documents', joiningFee: 'Checking the joining fee', referral: 'Adding the referral code', submit: 'Submitting for review' };
const SECTION_STAGE = { channels: 'start', identity: 'step2', business: 'step1', address: 'step1', bank: 'step3', documents: 'step4' };

const sameChannels = (a, b) => a.length === b.length && a.every((c) => b.includes(c));

export default function OnboardingScreen() {
  useEffect(() => { trackEvent('seller', 'onboarding_screen_view'); }, []);
  const { seller, identity, refreshSeller, signOut } = useAuth();
  const store = seller?.storeDetails || {};
  const [index, setIndex] = useState(0);
  const [showIssues, setShowIssues] = useState(false);
  const [channels, setChannels] = useState(() => (seller?.salesChannels || []).filter((c) => c === 'ecommerce' || c === 'grocery'));
  // Default delivery method for Shop All products — chosen here; after approval it can be changed from Profile (DeliveryDefaultCard).
  const [deliveryChoice, setDeliveryChoice] = useState(() => ({ method: seller?.defaultDeliveryMethod || '', fbbChargesAccepted: Boolean(seller?.fbbRegistration) }));
  const [deliveryInfo, setDeliveryInfo] = useState({ state: 'idle', data: null });
  // Quick Commerce delivery radius (km), required when Quick Commerce is chosen; the maximum comes from the server.
  const [quickRadius, setQuickRadius] = useState(() => (seller?.quickRadiusKm != null ? String(seller.quickRadiusKm) : ''));
  const quickMax = Number(deliveryInfo.data?.quickMaxRadiusKm);
  const [aadhaarNo, setAadhaarNo] = useState('');
  const [biz, setBiz] = useState({ storeName: store.name || seller?.businessName || '', description: store.description || '', pickupEmail: store.email || identity?.email || '' });
  const [address, setAddress] = useState({ street: store.address || '', landmark: store.landmark || '', district: store.city || '', state: store.state || '', pincode: store.pincode || '' });
  // GPS pin from "Use my current location": { lat, lng, accuracy }. Sent with step 1; null = typed address only.
  const [pin, setPin] = useState(() => (Number.isFinite(store.lat) && Number.isFinite(store.lng) ? { lat: store.lat, lng: store.lng } : null));
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState(null); // { tone, text }
  const [bank, setBank] = useState({ holderName: seller?.bankDetails?.holderName || '', bankName: seller?.bankDetails?.bankName || '', accountNumber: '', ifscCode: seller?.bankDetails?.ifsc || '' });
  const [docs, setDocs] = useState({ aadhaarFront: null, aadhaarBack: null, passbook: null, pan: null, businessCert: null });
  const [panNumber, setPanNumber] = useState(seller?.pan || '');
  const [gst, setGst] = useState({ choice: '', gstin: '', consent: false, contactName: '', message: '' });
  const [gstInfo, setGstInfo] = useState({ state: 'idle', fee: null });
  const [done, setDone] = useState({});
  const [running, setRunning] = useState(null);
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);
  // Joining fee (JoiningFeeCard): once the details are saved, the last step (submit) waits until it is paid or
  // "pay from earnings" is chosen. The server refuses Submit until then as well.
  const [feeStep, setFeeStep] = useState(false);
  const [feeState, setFeeState] = useState({ required: false });
  const onFeeState = useCallback((next) => setFeeState(next), []);
  const feeBlocksSubmit = feeStep && Boolean(feeState.required);
  const lock = useRef(false);
  const referralRef = useRef(null); // ReferralCodeCard: adds a code still in its box before Submit

  const registration = { channels, deliveryChoice, quickRadius, quickMax, aadhaarNo, biz, address, bank, docs, panNumber, gst };
  const section = SECTIONS[index];
  const issues = section.id === 'review' ? [] : sectionIssues(section.id, registration);
  const allIssues = useMemo(() => SECTIONS.slice(0, -1).flatMap((s) => sectionIssues(s.id, registration).map((m) => `${s.title}: ${m}`)),
    [channels, deliveryChoice, quickRadius, quickMax, aadhaarNo, biz, address, bank, docs, panNumber, gst]); // eslint-disable-line react-hooks/exhaustive-deps

  // Editing a section means its server call must be sent again, and the final submit too.
  const touch = (sectionId) => setDone((d) => ({ ...d, [SECTION_STAGE[sectionId]]: false, submit: false }));
  const edit = (sectionId, setter) => (value) => { touch(sectionId); setter(value); };
  const setDoc = (key, sectionId) => (value) => { touch(sectionId); setDocs((d) => ({ ...d, [key]: value })); };

  // Delivery methods, COD rules, duties and FBB charges, and the Quick Commerce radius maximum (server-provided),
  // loaded once a channel is chosen.
  useEffect(() => {
    if (!channels.length || deliveryInfo.state !== 'idle') return;
    setDeliveryInfo({ state: 'loading', data: null });
    getRegistrationDeliveryMethods()
      .then((data) => setDeliveryInfo({ state: data ? 'ready' : 'error', data }))
      .catch(() => setDeliveryInfo({ state: 'error', data: null }));
  }, [channels, deliveryInfo.state]);

  // GST assistance fee details (shown, never charged here).
  useEffect(() => {
    if (!['no_gstin', 'assistance', 'without_gstin'].includes(gst.choice) || gstInfo.state !== 'idle') return;
    setGstInfo({ state: 'loading', fee: null });
    getGstAssistanceCapabilities()
      .then((data) => setGstInfo({ state: 'ready', fee: data.fee || null }))
      .catch(() => setGstInfo({ state: 'error', fee: null }));
  }, [gst.choice, gstInfo.state]);

  const next = () => {
    setShowIssues(true);
    if (issues.length) return;
    setShowIssues(false);
    setIndex((i) => Math.min(SECTIONS.length - 1, i + 1));
  };
  const back = () => { setShowIssues(false); setIndex((i) => Math.max(0, i - 1)); };

  const runStage = async (stage) => {
    setProgress(null);
    if (stage === 'start') return startOnboarding(startOnboardingBody(channels, deliveryChoice, quickRadius));
    if (stage === 'step1') {
      return submitBusinessStep({
        businessName: biz.storeName.trim(),
        businessType: 'proprietorship',
        storeDetails: {
          name: biz.storeName.trim(), description: biz.description, address: address.street.trim(), landmark: address.landmark,
          city: address.district, state: address.state, pincode: address.pincode,
          phone: identity?.phone || '', email: biz.pickupEmail.trim(),
          ...(pin ? { lat: pin.lat, lng: pin.lng, source: 'gps', ...(Number.isFinite(pin.accuracy) ? { accuracy: Math.round(pin.accuracy) } : {}) } : {}),
        },
      });
    }
    if (stage === 'step2') return submitAadhaarStep({ aadhaarNumber: aadhaarNo, front: docs.aadhaarFront, back: docs.aadhaarBack }, setProgress);
    if (stage === 'step3') return submitBankStep({ accountNo: bank.accountNumber, ifsc: bank.ifscCode, holderName: bank.holderName.trim(), bankName: bank.bankName.trim(), passbook: docs.passbook }, setProgress);
    if (stage === 'step4') return submitLegalStep({ pan: panNumber.trim(), gst, panCard: docs.pan, tradeLicense: docs.businessCert }, setProgress);
    return submitApplication();
  };

  const submit = async () => {
    if (lock.current) return;
    if (allIssues.length) { showAlert('Complete your application', allIssues.slice(0, 6).join('\n')); return; }
    lock.current = true; setFailure(null);
    try {
      // A referral code left in the box (not yet "Add code") is added before anything is saved: the server stops
      // taking codes once the legal documents step is in (onboardingStep 5), long before the final Submit.
      setRunning('referral');
      try { await referralRef.current?.applyPending(); }
      catch (e) { setFailure({ stage: 'referral', message: `${(e.reason || e.message || 'Request failed').replace(/[.\s]+$/, '')}. Correct the code or clear the box.`, status: e.status }); return; }
      for (const stage of STAGES) {
        if (done[stage]) continue;
        if (stage === 'submit') {
          // Details saved: a joining fee still to choose or pay stops here (the card below shows the choice).
          setRunning('joiningFee');
          let joiningFee = null;
          try { joiningFee = await getJoiningFee(); }
          catch (e) { setFailure({ stage: 'joiningFee', message: e.message || 'Request failed', status: e.status }); return; }
          if (joiningFee?.required) {
            setFeeStep(true);
            ToastAndroid.show('Your details are saved. Choose how to pay the joining fee to send your application.', ToastAndroid.LONG);
            return;
          }
        }
        setRunning(stage);
        try { await runStage(stage); }
        catch (e) {
          setFailure({ stage, message: e.message || 'Request failed', status: e.status });
          return;
        }
        setDone((d) => ({ ...d, [stage]: true }));
      }
      await refreshSeller(); // The gate moves to the status screen (pending review).
    } finally { lock.current = false; setRunning(null); setProgress(null); }
  };

  // One GPS fix → pin the store there and fill the empty-or-stale address fields from the reverse lookup.
  // The seller can still edit every field afterwards.
  const fillFromCurrentLocation = async () => {
    if (locating) return;
    setLocating(true); setLocationNote(null);
    try {
      const position = await currentPosition();
      touch('address');
      setPin(position);
      let found = null;
      try { found = await reverseGeocode(position); } catch { /* the pin is still saved without an address */ }
      if (found && (found.address || found.city || found.state || found.pincode)) {
        setAddress((a) => ({
          ...a,
          street: found.address || a.street,
          district: found.city || a.district,
          state: found.state || a.state,
          pincode: found.pincode || a.pincode,
        }));
        setLocationNote({ tone: 'success', text: 'Store pinned at your current location and the address filled in. Check it and correct anything that is wrong.' });
      } else {
        setLocationNote({ tone: 'info', text: 'Store pinned at your current location, but the address could not be found. Please type it below.' });
      }
      if (Number.isFinite(position.accuracy) && position.accuracy > 100) {
        setLocationNote({ tone: 'warning', text: `Your location is approximate (± ${Math.round(position.accuracy)} m). Stand at your store, near a window or outdoors, and try again for a better pin.` });
      }
    } catch (e) {
      setLocationNote({ tone: 'error', text: e instanceof LocationError ? e.message : 'Could not get your location. Type your address instead.' });
    } finally { setLocating(false); }
  };

  // Registration has no "Sign out": the only reason to leave is a wrong mobile number, so offer exactly that.
  const changeNumber = () => showAlert('Use a different mobile number?', 'You will go back to the login screen. Details you entered here that are not submitted yet will be lost.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Change number', style: 'destructive', onPress: signOut },
  ]);

  const deliveryOptions = deliveryInfo.data?.options || [];
  const chosenDelivery = deliveryOptions.find((o) => o.value === deliveryChoice.method) || null;
  const unavailableDelivery = deliveryOptions.filter((o) => !o.available);

  const bankErrors = showIssues && section.id === 'bank' ? sellerBankErrors(bank) : {};
  const gstNo = ['no_gstin', 'assistance', 'without_gstin'].includes(gst.choice);

  return (
    <Screen edges={['top', 'bottom']} contentStyle={styles.centered}>
      <View style={styles.header}>
        <Text style={type.title}>Register your store</Text>
        <Text style={type.small}>Step {index + 1} of {SECTIONS.length} · {section.title}</Text>
        {identity?.phone ? (
          <Text style={type.small}>
            Registering with {identity.phone}
            {running ? null : <Text style={styles.link} accessibilityRole="button" onPress={changeNumber}>  ·  Change number</Text>}
          </Text>
        ) : null}
        <View style={styles.dots}>{SECTIONS.map((s, i) => <View key={s.id} style={[styles.dot, i <= index && styles.dotOn]} />)}</View>
      </View>

      {section.id === 'channels' ? (
        <Card title="Select your sales channels">
          {CHANNEL_CHOICES.map((c) => {
            const active = sameChannels(channels, c.value);
            return (
              <Pressable key={c.title} accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => edit('channels', setChannels)(c.value)}
                style={[styles.choice, active && styles.choiceOn]}>
                <Text style={[type.label, active && styles.on]}>{c.title}</Text>
                <Text style={type.small}>{c.hint}</Text>
              </Pressable>
            );
          })}
          {seller && seller.status !== 'incomplete' ? <Text style={type.small}>Sales channels can only be chosen during initial onboarding.</Text> : null}
        </Card>
      ) : null}

      {section.id === 'channels' && channels.includes('grocery') ? (
        <Card title="Quick Commerce delivery radius">
          <AppInput label="How far from your store will you deliver Quick Commerce orders? (km)" required keyboardType="decimal-pad"
            value={quickRadius} placeholder={Number.isFinite(quickMax) && quickMax > 0 ? `Up to ${quickMax} km` : 'e.g. 5'}
            hint={Number.isFinite(quickMax) && quickMax > 0 ? `Up to ${quickMax} km from your store pin` : undefined}
            onChangeText={(t) => edit('channels', setQuickRadius)(t.replace(/[^0-9.]/g, ''))} />
          <Text style={type.small}>Customers farther than this from your store do not see your Quick Commerce products. You can change it later in Business settings.</Text>
        </Card>
      ) : null}

      {section.id === 'channels' && channels.includes('ecommerce') ? (
        <Card title="Default delivery method (Shop All)">
          <Text style={type.small}>Choose one. Every new product you add uses it automatically. You can change this default later from Profile, and individual products from Products.</Text>
          {deliveryInfo.state === 'loading' ? <Text style={type.small}>Loading delivery methods…</Text> : null}
          {deliveryInfo.state === 'error' ? (
            <InlineNotice tone="error">Could not load the delivery methods. <Text style={styles.on} onPress={() => setDeliveryInfo({ state: 'idle', data: null })}>Try again</Text></InlineNotice>
          ) : null}
          {deliveryInfo.state === 'ready' ? (
            <OptionPicker label="Delivery method" required placeholder="Select a delivery method" value={deliveryChoice.method}
              options={deliveryOptions.filter((o) => o.available).map((o) => ({ value: o.value, label: o.label, hint: o.summary }))}
              onChange={(method) => { if (method !== deliveryChoice.method) edit('channels', setDeliveryChoice)({ method, fbbChargesAccepted: false }); }} />
          ) : null}
          {unavailableDelivery.length ? <Text style={type.small}>Not available right now: {unavailableDelivery.map((o) => o.label).join(', ')}.</Text> : null}
          {chosenDelivery ? (
            <View style={styles.details}>
              <Text style={type.small}>{chosenDelivery.summary}</Text>
              <DetailRow label="Payments" value={chosenDelivery.cod} />
              <DetailRow label="Charges" value={chosenDelivery.charges} />
              {(chosenDelivery.responsibilities || []).length ? (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>You will</Text>
                  {chosenDelivery.responsibilities.map((r) => <Text key={r} style={type.small}>•  {r}</Text>)}
                </View>
              ) : null}
            </View>
          ) : null}
          {deliveryChoice.method === 'fbb' ? (
            <View style={styles.fbbBox}>
              <Text style={type.label}>Fulfilled by Bulkimart — charges</Text>
              <Text style={type.small}>{describeFbbRates(deliveryInfo.data?.fbbCharges)}</Text>
              <InlineNotice tone="info">Choosing FBB submits an application and does not require payment. After Bulkimart approves your store, buy an FBB Service Subscription before adding FBB products or requesting stock pickup. Products go on sale only after the warehouse receives and verifies your stock.</InlineNotice>
              <SwitchRow label="I accept the Fulfilled by Bulkimart charges" hint="Approval and an active subscription are required before FBB operations start." value={deliveryChoice.fbbChargesAccepted}
                onValueChange={(v) => edit('channels', setDeliveryChoice)({ method: 'fbb', fbbChargesAccepted: v })} />
            </View>
          ) : null}
        </Card>
      ) : null}

      {section.id === 'identity' ? (
        <Card title="Identity verification">
          <KeyValueRow label="Verified mobile" value={identity?.phone || '—'} />
          <AppInput label="12-digit Aadhaar number" required keyboardType="number-pad" maxLength={12} value={aadhaarNo}
            onChangeText={(t) => edit('identity', setAadhaarNo)(t.replace(/\D/g, ''))} />
          <Text style={type.small}>Upload the front and back of your Aadhaar in the KYC documents step. Bulkimart verifies them during review; the server stores only the last 4 digits.</Text>
        </Card>
      ) : null}

      {section.id === 'business' ? (
        <Card title="Business profile">
          <AppInput label="Store name" required maxLength={160} placeholder="e.g. Sharma Kirana Store" value={biz.storeName}
            onChangeText={(t) => edit('business', setBiz)({ ...biz, storeName: t })} />
          <AppInput label="Store description" multiline maxLength={2000} value={biz.description}
            onChangeText={(t) => edit('business', setBiz)({ ...biz, description: t })} />
        </Card>
      ) : null}

      {section.id === 'address' ? (
        <Card title="Where is your store?">
          <AppButton title={pin ? 'Update to my current location' : 'Use my current location'} variant="outline" loading={locating} disabled={locating} onPress={fillFromCurrentLocation} />
          <Text style={type.small}>{pin ? 'Store pinned on the map. ' : ''}Stand at your store and tap the button to fill the address automatically, or type it below.</Text>
          {locationNote ? <InlineNotice tone={locationNote.tone}>{locationNote.text}</InlineNotice> : null}
          <AppInput label="Street address" required maxLength={500} value={address.street} onChangeText={(t) => edit('address', setAddress)({ ...address, street: t })} />
          <AppInput label="Landmark" maxLength={200} value={address.landmark} onChangeText={(t) => edit('address', setAddress)({ ...address, landmark: t })} />
          <AppInput label="City / district" maxLength={100} value={address.district} onChangeText={(t) => edit('address', setAddress)({ ...address, district: t })} />
          <AppInput label="State" maxLength={100} value={address.state} onChangeText={(t) => edit('address', setAddress)({ ...address, state: t })} />
          <AppInput label="Pincode" required keyboardType="number-pad" maxLength={6} value={address.pincode} onChangeText={(t) => edit('address', setAddress)({ ...address, pincode: t.replace(/\D/g, '') })} />
          <AppInput label="Pickup contact email" required keyboardType="email-address" autoCapitalize="none" maxLength={254} placeholder="e.g. store@example.com"
            value={biz.pickupEmail} onChangeText={(t) => edit('address', setBiz)({ ...biz, pickupEmail: t })} />
        </Card>
      ) : null}

      {section.id === 'bank' ? (
        <Card title="Bank details">
          <AppInput label="Account holder name" required maxLength={100} placeholder="Name as in bank passbook" value={bank.holderName} error={bankErrors.holderName}
            onChangeText={(t) => edit('bank', setBank)({ ...bank, holderName: t })} />
          <AppInput label="Bank name" required maxLength={100} placeholder="e.g. HDFC Bank / SBI" value={bank.bankName} error={bankErrors.bankName}
            onChangeText={(t) => edit('bank', setBank)({ ...bank, bankName: t })} />
          <AppInput label="Bank account number" required keyboardType="number-pad" maxLength={18} value={bank.accountNumber} error={bankErrors.accountNumber}
            onChangeText={(t) => edit('bank', setBank)({ ...bank, accountNumber: t.replace(/\D/g, '') })} secureTextEntry={false} />
          <AppInput label="IFSC code" required autoCapitalize="characters" maxLength={11} placeholder="e.g. HDFC0001234" value={bank.ifscCode} error={bankErrors.ifscCode}
            onChangeText={(t) => edit('bank', setBank)({ ...bank, ifscCode: t.toUpperCase() })} />
        </Card>
      ) : null}

      {section.id === 'documents' ? (
        <Card title="Upload KYC documents">
          <DocumentField label="Aadhaar — Front" required value={docs.aadhaarFront} onChange={setDoc('aadhaarFront', 'identity')} />
          <DocumentField label="Aadhaar — Back" required value={docs.aadhaarBack} onChange={setDoc('aadhaarBack', 'identity')} />
          <DocumentField label="Bank passbook / cancelled cheque" required value={docs.passbook} onChange={setDoc('passbook', 'bank')} />
          <AppInput label="PAN number" required autoCapitalize="characters" maxLength={10} placeholder="e.g. ABCPV1234K" value={panNumber}
            onChangeText={(t) => edit('documents', setPanNumber)(t.toUpperCase())} />
          <DocumentField label="PAN card scan" hint="Optional" value={docs.pan} onChange={setDoc('pan', 'documents')} />
          <DocumentField label="Business registration certificate" hint="Optional" value={docs.businessCert} onChange={setDoc('businessCert', 'documents')} />

          <View style={styles.gst}>
            <Text style={type.label}>GST registration · Do you have a GSTIN? *</Text>
            <View style={styles.row}>
              {[['has_gstin', 'Yes'], ['no_gstin', 'No']].map(([value, label]) => {
                const active = value === 'has_gstin' ? gst.choice === 'has_gstin' : gstNo;
                return (
                  <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: active }} style={[styles.pill, active && styles.choiceOn]}
                    onPress={() => edit('documents', setGst)(value === 'has_gstin' ? { ...gst, choice: 'has_gstin', consent: false } : { ...gst, choice: 'no_gstin', gstin: '', consent: false })}>
                    <Text style={[type.label, active && styles.on]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {gst.choice === 'has_gstin' ? (
              <AppInput label="GSTIN" required autoCapitalize="characters" maxLength={15} value={gst.gstin}
                onChangeText={(t) => edit('documents', setGst)({ ...gst, gstin: t.toUpperCase() })} />
            ) : null}
            {gstNo ? (
              <>
                <Text style={type.label}>Would you like Bulkimart to help you apply for GST?</Text>
                {/* Full-width radio rows with a tick, so the choice is obvious and the label never wraps into a narrow box. */}
                <View style={styles.radioList}>
                  {[['assistance', 'Yes, apply through Bulkimart', 'Our team helps you get a GSTIN'], ['without_gstin', 'No, continue without GST', 'You can add a GSTIN later']].map(([value, label, hint]) => {
                    const on = gst.choice === value;
                    return (
                      <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={label} style={[styles.radioRow, on && styles.choiceOn]}
                        onPress={() => edit('documents', setGst)({ ...gst, choice: value, ...(value === 'without_gstin' ? { consent: false } : {}) })}>
                        <View style={[styles.radio, on && styles.radioOn]}>{on ? <Text style={styles.radioTick}>✓</Text> : null}</View>
                        <View style={styles.flex}>
                          <Text style={[type.label, on && styles.on]}>{label}</Text>
                          <Text style={type.small}>{hint}</Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
                {gstInfo.state === 'loading' ? <Text style={type.small}>Loading GST assistance details…</Text> : null}
                {gstInfo.state === 'error' ? <InlineNotice tone="warning">We couldn't load GST assistance details. You can still request assistance.</InlineNotice> : null}
              </>
            ) : null}
            {gst.choice === 'assistance' ? (
              <View style={styles.box}>
                <Text style={type.small}>
                  {gstInfo.fee?.amountPaise != null
                    ? `Bulkimart service fee: ₹${(gstInfo.fee.amountPaise / 100).toFixed(2)}. Pay after submitting your seller application, from the GST assistance section on the seller website.`
                    : 'The service fee is shown in the GST assistance section after you submit.'}
                  {' '}This is a request for assistance, not a government GST application or approval. No fee is collected during registration.
                </Text>
                <AppInput label="Contact name" required maxLength={100} value={gst.contactName} onChangeText={(t) => edit('documents', setGst)({ ...gst, contactName: t })} />
                <AppInput label="Message (optional)" multiline maxLength={2000} value={gst.message} onChangeText={(t) => edit('documents', setGst)({ ...gst, message: t })} />
                <SwitchRow label="I request GST registration assistance and consent to Bulkimart using my application details for it" value={gst.consent}
                  onValueChange={(v) => edit('documents', setGst)({ ...gst, consent: v })} />
              </View>
            ) : null}
          </View>
        </Card>
      ) : null}

      {section.id === 'review' ? <ReferralCodeCard ref={referralRef} /> : null}
      {section.id === 'review' ? <JoiningFeeCard mode="register" onState={onFeeState} reloadKey={feeStep ? 'saved' : 'draft'} /> : null}
      {section.id === 'review' ? (
        <Card title="Review & submit">
          <KeyValueRow label="Sales channels" value={channels.map((c) => (c === 'grocery' ? 'Quick Commerce' : 'Shop All')).join(' + ') || '—'} />
          {channels.includes('grocery') ? <KeyValueRow label="Quick Commerce delivery radius" value={quickRadius ? `${quickRadius} km` : '—'} /> : null}
          {channels.includes('ecommerce') ? (
            <KeyValueRow label="Default delivery method" value={DELIVERY_LABELS[deliveryChoice.method] ? `${DELIVERY_LABELS[deliveryChoice.method]}${deliveryChoice.method === 'fbb' ? ' (awaiting Bulkimart approval)' : ''}` : '—'} />
          ) : null}
          <KeyValueRow label="Store name" value={biz.storeName || '—'} />
          <KeyValueRow label="Address" value={[address.street, address.landmark, address.district, address.state, address.pincode].filter(Boolean).join(', ') || '—'} />
          <KeyValueRow label="Pickup email" value={biz.pickupEmail || '—'} />
          <KeyValueRow label="Aadhaar" value={aadhaarNo ? `XXXX-XXXX-${aadhaarNo.slice(-4)}` : '—'} />
          <KeyValueRow label="Bank" value={bank.bankName ? `${bank.bankName} · ••••${bank.accountNumber.slice(-4)} · ${bank.ifscCode}` : '—'} />
          <KeyValueRow label="PAN" value={panNumber || '—'} />
          <KeyValueRow label="GST" value={gst.choice === 'has_gstin' ? gst.gstin : gst.choice === 'assistance' ? 'Assistance requested' : gst.choice === 'without_gstin' ? 'Continue without GST' : '—'} />
          <KeyValueRow label="Documents" value={Object.values(docs).filter(Boolean).length + ' attached'} />
          {allIssues.length ? <InlineNotice tone="warning">{allIssues.join('\n')}</InlineNotice> : null}

          {running ? <UploadProgress progress={progress} label={STAGE_LABEL[running]} /> : null}
          {failure ? (
            <InlineNotice tone="error">
              {STAGE_LABEL[failure.stage]} failed: {failure.message}
              {failure.status === 401 ? ' Your session expired; sign in again.' : ' Fix the problem if needed and tap Submit again. Steps already saved are not sent again.'}
            </InlineNotice>
          ) : null}
          <AppButton
            title={feeBlocksSubmit ? 'Choose how to pay the joining fee above' : failure ? 'Retry submission' : feeStep ? 'Send application' : 'Submit application'}
            variant="accent" loading={!!running} disabled={!!running || allIssues.length > 0 || feeBlocksSubmit} onPress={submit}
          />
          <Text style={type.small}>Your application is reviewed by Bulkimart. The seller panel opens once it is approved.</Text>
        </Card>
      ) : null}

      {showIssues && issues.length ? <InlineNotice tone="error">{issues.join('\n')}</InlineNotice> : null}

      <View style={styles.nav}>
        {index > 0 ? <AppButton title="Back" variant="outline" onPress={back} disabled={!!running} style={styles.flex} /> : null}
        {section.id !== 'review' ? <AppButton title="Continue" onPress={next} style={styles.flex} /> : null}
      </View>
    </Screen>
  );
}

function DetailRow({ label, value }) {
  if (!value) return null;
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={type.small}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Short steps sit in the middle of the screen; long ones still scroll from the top.
  centered: { flexGrow: 1, justifyContent: 'center' },
  header: { gap: 4 },
  link: { color: colors.primaryDark, fontWeight: '700' },
  details: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm, backgroundColor: colors.aquaLight },
  detailRow: { gap: 2 },
  detailLabel: { fontSize: 12, fontWeight: '700', color: colors.text },
  dots: { flexDirection: 'row', gap: 6, marginTop: spacing.sm },
  dot: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.border },
  dotOn: { backgroundColor: colors.primaryDark },
  choice: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  choiceOn: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  fbbBox: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  on: { color: colors.primaryDark },
  gst: { gap: spacing.sm, marginTop: spacing.sm },
  radioList: { gap: spacing.sm },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.white },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryDark },
  radioTick: { color: colors.white, fontSize: 14, fontWeight: '800', lineHeight: 16 },
  row: { flexDirection: 'row', gap: spacing.sm },
  pill: { minHeight: 44, paddingHorizontal: spacing.lg, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  box: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  nav: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
});
