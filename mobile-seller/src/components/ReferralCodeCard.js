import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ToastAndroid } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppInput from './AppInput';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import * as referralApi from '../services/referral.api';
import { getDeviceId } from '../services/push';
import { getInviteCode, INVITE_CODE_HINT } from '../utils/inviteCode';
import { type } from '../theme';

/**
 * Registration: who referred this seller, or a box to add a seller friend's code they skipped at sign-up. The server
 * accepts it only before the application is submitted (POST /api/referrals/apply).
 *
 * A code sitting in the box (typed, or filled from the invite link) but not yet added would be lost on Submit, so the
 * screen calls ref.applyPending() before submitting: it adds that code, or throws with the reason so the rider can
 * fix or clear it. Nothing in the box, or already referred: nothing to do.
 */
const ReferralCodeCard = forwardRef(function ReferralCodeCard(_props, ref) {
  const [joined, setJoined] = useState(undefined);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setJoined(await referralApi.getJoinedReferral()); } catch { setJoined(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Installed from a friend's invite link: offer their code (utils/inviteCode).
  const [inviteCode, setInviteCode] = useState(null);
  useEffect(() => {
    let live = true;
    getInviteCode().then((c) => { if (live && c) { setInviteCode(c); setCode((prev) => prev || c); } });
    return () => { live = false; };
  }, []);

  const send = async (value) => {
    await referralApi.applyReferralCode(value, await getDeviceId().catch(() => undefined));
    ToastAndroid.show('Referral code added', ToastAndroid.SHORT);
    await load();
  };

  const apply = async () => {
    setBusy(true); setError('');
    try { await send(code.trim()); } catch (e) { setError(e.message || 'Could not add the code.'); }
    finally { setBusy(false); }
  };

  // Latest values for the Submit button (the handle below is created once).
  const latest = useRef({ joined, code });
  latest.current = { joined, code };
  useImperativeHandle(ref, () => ({
    applyPending: async () => {
      const { joined: current, code: typed } = latest.current;
      const value = (typed || '').trim();
      if (current || value.length < 4) return false;
      setBusy(true); setError('');
      try {
        await send(value);
        return true;
      } catch (e) {
        const message = e?.message || 'Could not add the code.';
        // Stop Submit only for what the rider can fix: a wrong code, their own code, or no connection. Anything else
        // (codes closed for now, already referred, application already sent once) must not hold the application up.
        const fixable = e?.status === 0 || /not valid|your own/i.test(message);
        if (!fixable) { await load(); setError(message); return false; }
        setError(message);
        throw Object.assign(new Error(`Referral code: ${message.replace(/[.\s]+$/, '')}. Correct the code or clear the box, then submit again.`), { reason: message });
      } finally { setBusy(false); }
    },
  }), [load]); // eslint-disable-line react-hooks/exhaustive-deps

  if (joined === undefined) return null;
  if (joined) {
    return <Card title="Referral"><Text style={type.body}>Referred by {joined.referrerName} (code {joined.code}).</Text></Card>;
  }
  return (
    <Card title="Have a referral code?">
      <Text style={type.small}>If a seller friend invited you, add their code before you submit your application.</Text>
      <AppInput label="Referral code" value={code} autoCapitalize="characters" hint={inviteCode && code === inviteCode ? INVITE_CODE_HINT : undefined}
        onChangeText={(v) => { setCode(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)); setError(''); }} />
      <AppButton title="Add code" variant="outline" loading={busy} disabled={code.trim().length < 4} onPress={apply} />
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    </Card>
  );
});

export default ReferralCodeCard;
