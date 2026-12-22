import { useEffect, useState } from 'react';
import { onParcelCatalogue, parcelServiceName, parcelServiceShortName } from './parcelCatalogue';

/** The admin's name for the parcel service (Services tab, bottom bar), refreshed when the catalogue loads. */
export default function useParcelServiceName() {
  const [names, setNames] = useState(() => ({ name: parcelServiceName(), shortName: parcelServiceShortName() }));
  useEffect(() => onParcelCatalogue(r => setNames({ name: parcelServiceName(r?.policy), shortName: parcelServiceShortName(r?.policy) })), []);
  return names;
}
