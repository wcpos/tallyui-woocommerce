// The till id; the bound register is the drawer. The register session, the sale and the
// receipt all carry it.
// If this ever becomes configurable, an empty id needs its own test: hasLiveMark refuses a draft with an empty register id.
export const REGISTER_ID = 'web';
