/**
 * Query normalisation and full-text query construction.
 *
 * Tokens are reduced to [a-z0-9] before being placed into a tsquery string, so user
 * input can never inject tsquery operators. Each token is OR-ed with textile synonyms
 * and common Indian spelling variants, e.g. "banarsi" -> (banarsi | banarasi).
 */

/** Lower-case, strip punctuation, collapse spaces. Used for search_queries grouping. */
export function normalizeQuery(q: string): string {
  return q
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

const SYNONYMS: Record<string, string[]> = {
  flower: ['floral'], flowers: ['floral'], flowery: ['floral'], floral: ['flower'],
  dots: ['polka'], dot: ['polka'], dotted: ['polka'],
  banarsi: ['banarasi'], benarasi: ['banarasi'], benarsi: ['banarasi'], banaras: ['banarasi'], varanasi: ['banarasi'],
  kanjeevaram: ['kanjivaram'], kanchipuram: ['kanjivaram'], kanchi: ['kanjivaram'], kanjivaram: ['kanchipuram'],
  chikan: ['chikankari'], chicken: ['chikankari'], chickenkari: ['chikankari'], chikenkari: ['chikankari'], lucknowi: ['chikankari'],
  malmal: ['mulmul'], mul: ['mulmul'],
  tusser: ['tussar'], tussore: ['tussar'], tasar: ['tussar'],
  sari: ['saree'], sarees: ['saree'],
  kurti: ['kurta'], kurtis: ['kurta'],
  pant: ['trouser'], pants: ['trouser'],
  blockprint: ['block'], handblock: ['block'],
  georgett: ['georgette'], jorjet: ['georgette'],
  shiffon: ['chiffon'], chifon: ['chiffon'],
  lenin: ['linen'], linan: ['linen'],
  khaadi: ['khadi'],
  wedding: ['bridal'], shaadi: ['bridal'], bridal: ['wedding'],
  curtains: ['curtain'], drapes: ['curtain'],
  sofa: ['upholstery'], upholstry: ['upholstery'],
  bedsheet: ['sheeting'], bedsheets: ['sheeting'],
  // ready-made garments: common Indian spellings
  chudithaar: ['churidar'], chudithar: ['churidar'], chudidar: ['churidar'], churidhar: ['churidar'], churidaar: ['churidar'], chooridar: ['churidar'],
  lengha: ['lehenga'], lehnga: ['lehenga'], lahenga: ['lehenga'], lehanga: ['lehenga'], lehengas: ['lehenga'], ghagra: ['lehenga'], chaniya: ['lehenga'],
  choly: ['choli'], cholis: ['choli'], cholli: ['choli'],
  dupata: ['dupatta'], duppatta: ['dupatta'], chunni: ['dupatta'], chunari: ['dupatta'], odhni: ['dupatta'],
  salvar: ['salwar'], shalwar: ['salwar'],
  nightie: ['nighty'], nighties: ['nighty'], nightgown: ['nighty'], maxi: ['nighty', 'dress'],
  pajama: ['pyjama'], payjama: ['pyjama'], pajamas: ['pyjama'], pyjamas: ['pyjama'],
  tshirt: ['t-shirt'], tshirts: ['t-shirt'], tee: ['t-shirt'], tees: ['t-shirt'],
  anarkalli: ['anarkali'], anarkalis: ['anarkali'], mastaani: ['mastani'],
  frock: ['dress'], frocks: ['dress'], blouses: ['blouse'], croptop: ['crop'],
  kurties: ['kurti'], kurthi: ['kurti'], kurthis: ['kurti'], kurthies: ['kurti'], kurtee: ['kurti'], kurtees: ['kurti'],
  kurtha: ['kurta'], kurthas: ['kurta'],
  chudi: ['churidar'], dupattas: ['dupatta'], nightdress: ['nighty'], nightdresses: ['nighty'],
};

export function searchTokens(q: string): string[] {
  return normalizeQuery(q)
    .split(/[\s-]+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 8);
}

/**
 * Builds a to_tsquery('english', ...) string.
 * strict: every word must match (AND). relaxed: any word may match (OR).
 * Returns null if nothing searchable remains.
 */
export function buildTsQuery(q: string, mode: 'strict' | 'relaxed'): string | null {
  const groups = searchTokens(q).map((t) => {
    const alts = [t, ...(SYNONYMS[t] ?? [])];
    return alts.length > 1 ? `(${alts.join(' | ')})` : t;
  });
  if (!groups.length) return null;
  return groups.join(mode === 'strict' ? ' & ' : ' | ');
}
