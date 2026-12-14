import React, { useMemo, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import ChipRow from '../../components/ChipRow';
import { InlineNotice } from '../../components/StateViews';
import { getReportDownloadLink } from '../../services/seller.api';
import { API_BASE_URL } from '../../config/env';
import { monthName, recentMonths } from '../../utils/format';
import { spacing, type } from '../../theme';

const REPORTS = [
  { kind: 'gst', title: 'GST Report', hint: 'Every invoice and credit note line for the month, with taxable value, CGST, SGST and IGST.', monthly: true },
  { kind: 'revenue', title: 'Revenue Report', hint: 'Delivered orders in the month: item sales, discounts, commission, TCS, TDS and your net earning.', monthly: true },
  { kind: 'payments', title: 'Payments to Date', hint: 'Every payout Bulkimart has sent to your bank account.' },
  { kind: 'outstanding', title: 'Outstanding Payments', hint: 'Money earned but not yet paid out, order by order.' },
];

// The app has no file manager of its own: it opens a short-lived signed link and the
// phone's browser saves the CSV to Downloads (opens in Excel / Google Sheets).
export default function ReportDownloadsScreen() {
  const months = useMemo(() => recentMonths(), []);
  const [month, setMonth] = useState(months[0]);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);

  const download = async (report) => {
    setBusy(report.kind); setNotice(null);
    try {
      const path = await getReportDownloadLink(report.kind, report.monthly ? month : undefined);
      await Linking.openURL(`${API_BASE_URL}${path}`);
      setNotice({ tone: 'success', text: `${report.title} opened in your browser to download.` });
    } catch (e) {
      setNotice({ tone: 'error', text: e?.message || 'The report could not be downloaded. Please try again.' });
    } finally { setBusy(''); }
  };

  return (
    <Screen>
      <Text style={type.small}>Reports download as CSV files that open in Excel or Google Sheets.</Text>
      <Text style={type.label}>Month for GST and Revenue</Text>
      <ChipRow accessibilityLabel="Report month" value={month} onChange={setMonth}
        options={months.map((m) => ({ value: m, label: monthName(m) }))} />
      {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : null}
      {REPORTS.map((report) => (
        <Card key={report.kind} title={report.title}>
          <View style={styles.body}>
            <Text style={type.small}>{report.hint}</Text>
            <AppButton small title={busy === report.kind ? 'Preparing…' : report.monthly ? `Download ${monthName(month)}` : 'Download'}
              disabled={!!busy} onPress={() => download(report)} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({ body: { gap: spacing.sm } });
