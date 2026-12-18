import type { CloudCatalogEntry, CloudListing, CloudConnection } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
type Entry = CloudCatalogEntry | CloudListing | CloudConnection | undefined;
export function admissionKey(row: Entry): TranslationKeys {
  if (!row || !('availability' in row)) return 'com_ui_cloud_catalog_unverified';
  if (row.admissionReason === 'DETAIL_UNAVAILABLE') return 'com_ui_cloud_detail_unavailable';
  if (row.availability === 'EXTERNAL_SETUP') return 'com_ui_cloud_external_setup';
  if (row.availability === 'LOCAL_ONLY') return 'com_ui_cloud_catalog_local';
  if (row.availability === 'LEGACY_SSE') return 'com_ui_cloud_legacy_unsupported';
  if (row.admissionReason === 'UNSUPPORTED_AUTH') return 'com_ui_cloud_auth_unsupported';
  return 'com_ui_cloud_catalog_unverified';
}
export function admissionDescription(row: Entry): TranslationKeys {
  if (!row || !('availability' in row)) return 'com_ui_cloud_catalog_admission';
  if (row.admissionReason === 'DETAIL_UNAVAILABLE') return 'com_ui_cloud_detail_retry';
  if (row.availability === 'EXTERNAL_SETUP') return 'com_ui_cloud_external_setup_note';
  if (row.availability === 'LOCAL_ONLY') return 'com_ui_cloud_local_only_note';
  if (row.availability === 'LEGACY_SSE') return 'com_ui_cloud_transport_legacy_note';
  if (row.admissionReason === 'UNSUPPORTED_AUTH') return 'com_ui_cloud_auth_unsupported_note';
  return 'com_ui_cloud_catalog_admission';
}
