import { Award, Briefcase, Building2, Factory, FileText, Globe, ReceiptIndianRupee, Scale, Shield, Stamp, Utensils } from 'lucide-react';
import { apiUrl } from '../../utils/api';

// Icons the admin can pick for a service (same keys as the server's SERVICE_ICONS and the customer app).
export const SERVICE_ICON_CHOICES = [
  ['building', 'Company / building', Building2], ['trademark', 'Trademark / stamp', Stamp], ['food', 'Food licence', Utensils],
  ['factory', 'Factory / MSME', Factory], ['receipt', 'Tax / GST', ReceiptIndianRupee], ['file', 'Document / agreement', FileText],
  ['scale', 'Legal', Scale], ['shield', 'Protection', Shield], ['briefcase', 'Business', Briefcase], ['globe', 'Import / export', Globe], ['award', 'Certificate', Award],
];
const ICONS = Object.fromEntries(SERVICE_ICON_CHOICES.map(([k, , I]) => [k, I]));

// The icon for a service: the one the admin picked, else one guessed from its name.
export function serviceIcon(name = '', icon = '') {
  if (icon && ICONS[icon]) return ICONS[icon];
  const n = (name || '').toLowerCase();
  if (/trademark|brand|logo/.test(n)) return Stamp;
  if (/private limited|llp|company|incorporat|partnership/.test(n)) return Building2;
  if (/fssai|food/.test(n)) return Utensils;
  if (/msme|udyam|factory|shop act/.test(n)) return Factory;
  if (/gst|tax|itr|account/.test(n)) return ReceiptIndianRupee;
  if (/agreement|deed|contract|affidavit/.test(n)) return FileText;
  return Scale;
}

// The picture the admin uploaded for a service, as a full URL (or '' when there is none).
export const serviceImageSrc = (url) => !url ? '' : url.startsWith('/uploads/') ? apiUrl(url) : url;

// ₹8,258.82 — Indian digit grouping, always two decimals.
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
