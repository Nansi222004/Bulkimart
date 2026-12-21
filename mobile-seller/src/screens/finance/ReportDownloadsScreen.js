import React, { useMemo, useRef, useState } from 'react';
import { Linking, NativeModules, Platform, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import ChipRow from '../../components/ChipRow';
import { InlineNotice } from '../../components/StateViews';
import { getReportDownloadLink } from '../../services/seller.api';
import { API_BASE_URL } from '../../config/env';
import { monthName, recentMonths } from '../../utils/format';
import { colors, spacing, type } from '../../theme';
import { formatDate } from '../../utils/dateFormat';

const SECTIONS = [
  { title: 'Tax', reports: [
    { kind: 'gst', title: 'GST Report', hint: 'Every invoice and credit note line for the month, with taxable value, CGST, SGST and IGST.', monthly: true },
    { kind: 'tax_invoices', title: 'Tax Invoice', hint: 'One row per tax invoice and credit note issued in the month, with its totals. Open any single invoice from Invoices.', monthly: true },
    { kind: 'bulkimart_charges', title: 'Supplier Tax Invoice (Bulkimart charges)', hint: 'Commission Bulkimart charged you in the month and the GST on it, plus TCS and TDS, order by order.', monthly: true },
  ] },
  { title: 'Money', reports: [
    { kind: 'revenue', title: 'Revenue Report', hint: 'Delivered orders in the month: item sales, discounts, commission, TCS, TDS and your net earning.', monthly: true },
    { kind: 'payments', title: 'Payments to Date', hint: 'Every payout Bulkimart has sent to your bank account.' },
    { kind: 'outstanding', title: 'Outstanding Payments', hint: 'Money earned but not yet paid out, order by order.' },
  ] },
  { title: 'Reviews', reports: [
    { kind: 'reviews', title: 'Product Reviews', hint: 'Every customer review of your products: rating, comment and whether it is published.' },
  ] },
];

// Same name the server gives the file (services/sellerReports.service.js).
const fileName = (kind, month) => `bulkimart-${kind}-${month || formatDate(new Date())}.csv`;
const Native = Platform.OS === 'android' ? NativeModules.BulkimartReportDownload ?? null : null;

/**
 * Report CSVs (open in Excel / Google Sheets). The file is saved straight to the phone's Downloads folder inside the
 * app (native DownloadManager, ../../android/.../download). It no longer opens the browser, where phone security apps
 * (Motorola "Potentially risky website") could stop it while the app said it had worked. Android 9 and older, or an
 * app build without the module, still fall back to the browser, and the message then says so.
 * Only one report is prepared at a time; the other buttons stay normal (a tap meanwhile is ignored) instead of fading.
 */
export default function ReportDownloadsScreen() {
  const months = useMemo(() => recentMonths(), []);
  const [month, setMonth] = useState(months[0]);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const working = useRef(false);

  const download = async (report) => {
    if (working.current) return;
    working.current = true; setBusy(report.kind); setNotice(null);
    const forMonth = report.monthly ? month : undefined;
    try {
      const url = `${API_BASE_URL}${await getReportDownloadLink(report.kind, forMonth)}`;
      let saved = null;
      if (Native?.download) {
        try { saved = await Native.download(url, fileName(report.kind, forMonth)); }
        catch (e) { if (e?.code !== 'UNSUPPORTED') throw e; }
      }
      if (saved) setNotice({ tone: 'success', text: `${report.title} saved to Downloads (${saved}). Tap the download notification to open it.` });
      else {
        await Linking.openURL(url);
        setNotice({ tone: 'info', text: `${report.title} opened in your browser. If the browser shows a warning, choose to continue to save the file.` });
      }
    } catch (e) {
      setNotice({ tone: 'error', text: e?.code === 'TIMEOUT' ? 'The download took too long. Check your internet and try again.' : e?.message || 'The report could not be downloaded. Please try again.' });
    } finally { working.current = false; setBusy(''); }
  };

  return (
    <Screen>
      <Text style={type.small}>Reports are saved to your phone's Downloads folder as CSV files that open in Excel or Google Sheets.</Text>
      <Text style={type.label}>Month for monthly reports</Text>
      <ChipRow accessibilityLabel="Report month" value={month} onChange={setMonth}
        options={months.map((m) => ({ value: m, label: monthName(m) }))} />
      {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : null}
      {SECTIONS.map((section) => (
        <View key={section.title} style={styles.section}>
          <Text style={styles.sectionTitle}>{section.title}</Text>
          {section.reports.map((report) => (
            <Card key={report.kind} title={report.title}>
              <View style={styles.body}>
                <Text style={type.small}>{report.hint}</Text>
                <AppButton small loading={busy === report.kind} accessibilityLabel={`Download ${report.title}`}
                  title={report.monthly ? `Download ${monthName(month)}` : 'Download'} onPress={() => download(report)} />
              </View>
            </Card>
          ))}
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  section: { gap: spacing.sm },
  sectionTitle: { marginTop: spacing.sm, fontSize: 13, fontWeight: '800', letterSpacing: 0.5, color: colors.textSecondary, textTransform: 'uppercase' },
});
