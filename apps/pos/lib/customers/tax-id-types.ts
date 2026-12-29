interface TaxIdType {
  type: string;
  label: string;
  example: string;
  /** The country a new row of this type gets; the EU's own number and "Other" belong to no single one. */
  country?: string;
  pattern?: RegExp;
}

// WCPOS v2's tax id types: its order, examples and patterns, except India's: a GSTIN has 15 characters, v2's pattern asks for 16.
export const TAX_ID_TYPES: readonly TaxIdType[] = [
  { type: 'eu_vat', label: 'EU VAT', example: 'DE123456789', pattern: /^[A-Z]{2}[A-Z0-9]{8,12}$/ },
  { type: 'gb_vat', label: 'UK VAT', example: 'GB123456789', country: 'GB', pattern: /^GB(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/ },
  { type: 'au_abn', label: 'Australia ABN', example: '12345678901', country: 'AU', pattern: /^\d{11}$/ },
  { type: 'br_cpf', label: 'Brazil CPF', example: '123.456.789-00', country: 'BR', pattern: /^\d{3}\.?\d{3}\.?\d{3}-?\d{2}$/ },
  { type: 'br_cnpj', label: 'Brazil CNPJ', example: '12.345.678/0001-99', country: 'BR', pattern: /^\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}$/ },
  { type: 'in_gst', label: 'India GSTIN', example: '22AAAAA0000A1Z5', country: 'IN', pattern: /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/ },
  { type: 'it_cf', label: 'Italy Codice Fiscale', example: 'RSSMRA80A01H501U', country: 'IT', pattern: /^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$/ },
  { type: 'it_piva', label: 'Italy P. IVA', example: '12345678901', country: 'IT', pattern: /^\d{11}$/ },
  { type: 'es_nif', label: 'Spain NIF/CIF', example: 'A12345678', country: 'ES', pattern: /^[A-Z0-9]\d{7}[A-Z0-9]$/ },
  { type: 'ar_cuit', label: 'Argentina CUIT', example: '20-12345678-9', country: 'AR', pattern: /^\d{2}-?\d{8}-?\d$/ },
  { type: 'sa_vat', label: 'Saudi Arabia VAT', example: '300000000000003', country: 'SA', pattern: /^\d{15}$/ },
  { type: 'ca_gst_hst', label: 'Canada GST/HST', example: '123456789RT0001', country: 'CA', pattern: /^\d{9}(RT\d{4})?$/ },
  { type: 'us_ein', label: 'US EIN', example: '12-3456789', country: 'US', pattern: /^\d{2}-?\d{7}$/ },
  { type: 'other', label: 'Other', example: '' },
];

/** Undefined for a type the store has and this table does not. */
export const taxIdType = (type: string): TaxIdType | undefined => TAX_ID_TYPES.find(known => known.type === type);

const SUGGESTED: Readonly<Record<string, readonly string[]>> = {
  ES: ['es_nif', 'eu_vat'], IT: ['it_piva', 'it_cf', 'eu_vat'], GB: ['gb_vat'], AU: ['au_abn'], BR: ['br_cpf', 'br_cnpj'],
  IN: ['in_gst'], AR: ['ar_cuit'], SA: ['sa_vat'], CA: ['ca_gst_hst'], US: ['us_ein'],
};
const OTHER_EU = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'LT', 'LU', 'LV', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);

/** The types a customer in this country is likely to have, the likeliest first. */
export const suggestedTaxIdTypes = (country: string): readonly string[] => SUGGESTED[country] ?? (OTHER_EU.has(country) ? ['eu_vat'] : []);

/** Whether the value looks like its type. True for a type without a pattern: there is nothing to compare with. */
export const matchesTaxIdFormat = (type: string, value: string): boolean =>
  taxIdType(type)?.pattern?.test(value.replace(/\s/g, '').toUpperCase()) ?? true;
