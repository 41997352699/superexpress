import { and, desc, eq, ilike } from 'drizzle-orm';
import type { GeocodeSuggestion } from '../src/types.ts';
import { db, haversineKm } from './db.ts';
import { addressNeighborhoodOverrides } from '../src/db/schema.ts';

const CURITIBA_CENTER_LAT = -25.4284;
const CURITIBA_CENTER_LNG = -49.2733;

interface CatalogStreet {
  street: string;
  neighborhood: string;
  city: string;
  cep: string;
  lat: number;
  lng: number;
  numStart?: number;
  numEnd?: number;
}

/**
 * Base oficial estruturada de vias de Curitiba e RMC com faixas numéricas por bairro
 * (referência Prefeitura de Curitiba / IPPUC / Correios).
 */
const CURITIBA_RMC_CATALOG: CatalogStreet[] = [
  // Av. Marechal Floriano Peixoto (Curitiba — cruza vários bairros conforme numeração oficial)
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Centro', city: 'Curitiba', cep: '80010-130', lat: -25.4329, lng: -49.2692, numStart: 1, numEnd: 800 },
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Rebouças', city: 'Curitiba', cep: '80230-110', lat: -25.4438, lng: -49.2667, numStart: 801, numEnd: 2250 },
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Parolin', city: 'Curitiba', cep: '80220-000', lat: -25.4552, lng: -49.2618, numStart: 2251, numEnd: 3400 },
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Prado Velho', city: 'Curitiba', cep: '80215-000', lat: -25.4622, lng: -49.2572, numStart: 3401, numEnd: 4400 },
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Hauer', city: 'Curitiba', cep: '81610-000', lat: -25.4795, lng: -49.2485, numStart: 4401, numEnd: 6600 },
  { street: 'Av. Marechal Floriano Peixoto', neighborhood: 'Boqueirão', city: 'Curitiba', cep: '81630-000', lat: -25.4952, lng: -49.2394, numStart: 6601, numEnd: 11500 },

  // Av. Sete de Setembro (Curitiba)
  { street: 'Av. Sete de Setembro', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-165', lat: -25.4292, lng: -49.2568, numStart: 1, numEnd: 1350 },
  { street: 'Av. Sete de Setembro', neighborhood: 'Centro', city: 'Curitiba', cep: '80060-070', lat: -25.4372, lng: -49.2700, numStart: 1351, numEnd: 3750 },
  { street: 'Av. Sete de Setembro', neighborhood: 'Batel', city: 'Curitiba', cep: '80240-001', lat: -25.4426, lng: -49.2815, numStart: 3751, numEnd: 5650 },
  { street: 'Av. Sete de Setembro', neighborhood: 'Seminário', city: 'Curitiba', cep: '80240-001', lat: -25.4465, lng: -49.2952, numStart: 5651, numEnd: 7500 },

  // Av. República Argentina (Curitiba + homônimas RMC)
  { street: 'Av. República Argentina', neighborhood: 'Água Verde', city: 'Curitiba', cep: '80620-010', lat: -25.4552, lng: -49.2886, numStart: 1, numEnd: 2650 },
  { street: 'Av. República Argentina', neighborhood: 'Portão', city: 'Curitiba', cep: '80610-260', lat: -25.4765, lng: -49.2915, numStart: 2651, numEnd: 4150 },
  { street: 'Av. República Argentina', neighborhood: 'Novo Mundo', city: 'Curitiba', cep: '81050-000', lat: -25.4902, lng: -49.2932, numStart: 4151, numEnd: 5650 },
  { street: 'Av. República Argentina', neighborhood: 'Capão Raso', city: 'Curitiba', cep: '81110-000', lat: -25.5025, lng: -49.2948, numStart: 5651, numEnd: 8500 },
  { street: 'Rua República Argentina', neighborhood: 'Iná', city: 'São José dos Pinhais', cep: '83065-280', lat: -25.5546, lng: -49.1885 },
  { street: 'Rua República Argentina', neighborhood: 'Rio Verde', city: 'Colombo', cep: '83405-350', lat: -25.3318, lng: -49.1943 },

  // Av. Presidente Kennedy
  { street: 'Av. Presidente Kennedy', neighborhood: 'Rebouças', city: 'Curitiba', cep: '80220-200', lat: -25.4488, lng: -49.2685, numStart: 1, numEnd: 1750 },
  { street: 'Av. Presidente Kennedy', neighborhood: 'Água Verde', city: 'Curitiba', cep: '80610-010', lat: -25.4622, lng: -49.2804, numStart: 1751, numEnd: 3600 },
  { street: 'Av. Presidente Kennedy', neighborhood: 'Portão', city: 'Curitiba', cep: '80610-010', lat: -25.4712, lng: -49.2915, numStart: 3601, numEnd: 5800 },

  // Av. Paraná
  { street: 'Av. Paraná', neighborhood: 'Cabral', city: 'Curitiba', cep: '80035-130', lat: -25.4055, lng: -49.2528, numStart: 1, numEnd: 1800 },
  { street: 'Av. Paraná', neighborhood: 'Boa Vista', city: 'Curitiba', cep: '82510-000', lat: -25.3886, lng: -49.2478, numStart: 1801, numEnd: 3350 },
  { street: 'Av. Paraná', neighborhood: 'Bacacheri', city: 'Curitiba', cep: '82510-000', lat: -25.3772, lng: -49.2422, numStart: 3351, numEnd: 5800 },

  // Av. Manoel Ribas
  { street: 'Av. Manoel Ribas', neighborhood: 'Mercês', city: 'Curitiba', cep: '80810-000', lat: -25.4192, lng: -49.2875, numStart: 1, numEnd: 1200 },
  { street: 'Av. Manoel Ribas', neighborhood: 'Vista Alegre', city: 'Curitiba', cep: '80820-000', lat: -25.4112, lng: -49.3025, numStart: 1201, numEnd: 2600 },
  { street: 'Av. Manoel Ribas', neighborhood: 'Cascatinha', city: 'Curitiba', cep: '82020-000', lat: -25.4068, lng: -49.3155, numStart: 2601, numEnd: 4200 },
  { street: 'Av. Manoel Ribas', neighborhood: 'Santa Felicidade', city: 'Curitiba', cep: '82020-000', lat: -25.4018, lng: -49.3274, numStart: 4201, numEnd: 9000 },

  // Rua Mateus Leme
  { street: 'Rua Mateus Leme', neighborhood: 'Centro', city: 'Curitiba', cep: '80530-010', lat: -25.4218, lng: -49.2712, numStart: 1, numEnd: 850 },
  { street: 'Rua Mateus Leme', neighborhood: 'Centro Cívico', city: 'Curitiba', cep: '80530-010', lat: -25.4138, lng: -49.2708, numStart: 851, numEnd: 2400 },
  { street: 'Rua Mateus Leme', neighborhood: 'Abranches', city: 'Curitiba', cep: '82220-000', lat: -25.3882, lng: -49.2701, numStart: 2401, numEnd: 4200 },
  { street: 'Rua Mateus Leme', neighborhood: 'Pilarzinho', city: 'Curitiba', cep: '82115-000', lat: -25.3745, lng: -49.2695, numStart: 4201, numEnd: 7000 },

  // Av. João Gualberto
  { street: 'Av. João Gualberto', neighborhood: 'Alto da Glória', city: 'Curitiba', cep: '80030-000', lat: -25.4192, lng: -49.2642, numStart: 1, numEnd: 1000 },
  { street: 'Av. João Gualberto', neighborhood: 'Juvevê', city: 'Curitiba', cep: '80030-001', lat: -25.4112, lng: -49.2572, numStart: 1001, numEnd: 2300 },

  // Av. Victor Ferreira do Amaral
  { street: 'Av. Victor Ferreira do Amaral', neighborhood: 'Tarumã', city: 'Curitiba', cep: '82800-000', lat: -25.4242, lng: -49.2295, numStart: 1, numEnd: 1800 },
  { street: 'Av. Victor Ferreira do Amaral', neighborhood: 'Bairro Alto', city: 'Curitiba', cep: '82840-000', lat: -25.4205, lng: -49.2082, numStart: 1801, numEnd: 4600 },

  // Av. Winston Churchill
  { street: 'Av. Winston Churchill', neighborhood: 'Capão Raso', city: 'Curitiba', cep: '81130-000', lat: -25.4985, lng: -49.2952, numStart: 1, numEnd: 1850 },
  { street: 'Av. Winston Churchill', neighborhood: 'Pinheirinho', city: 'Curitiba', cep: '81150-050', lat: -25.5122, lng: -49.2958, numStart: 1851, numEnd: 4500 },

  // Vias Alto da XV / Juvevê / Cristo Rei / Alto da Glória (limites próximos ao Centro)
  { street: 'Rua Ubaldino do Amaral', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-150', lat: -25.4295, lng: -49.2572, numStart: 1, numEnd: 750 },
  { street: 'Rua Ubaldino do Amaral', neighborhood: 'Centro', city: 'Curitiba', cep: '80060-195', lat: -25.4342, lng: -49.2584, numStart: 751, numEnd: 1600 },
  { street: 'Rua Itupava', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-140', lat: -25.4248, lng: -49.2562, numStart: 1, numEnd: 950 },
  { street: 'Rua Itupava', neighborhood: 'Hugo Lange', city: 'Curitiba', cep: '80040-000', lat: -25.4198, lng: -49.2478, numStart: 951, numEnd: 2200 },
  { street: 'Rua Camões', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-230', lat: -25.4268, lng: -49.2535, numStart: 1, numEnd: 1100 },
  { street: 'Rua Camões', neighborhood: 'Hugo Lange', city: 'Curitiba', cep: '80040-180', lat: -25.4215, lng: -49.2472, numStart: 1101, numEnd: 2600 },
  { street: 'Rua Padre Germano Mayer', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-120', lat: -25.4281, lng: -49.2528, numStart: 1, numEnd: 1200 },
  { street: 'Rua Padre Germano Mayer', neighborhood: 'Cristo Rei', city: 'Curitiba', cep: '80050-270', lat: -25.4352, lng: -49.2508, numStart: 1201, numEnd: 2600 },
  { street: 'Rua José de Alencar', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-180', lat: -25.4285, lng: -49.2512, numStart: 1, numEnd: 1100 },
  { street: 'Rua José de Alencar', neighborhood: 'Cristo Rei', city: 'Curitiba', cep: '80050-240', lat: -25.4368, lng: -49.2489, numStart: 1101, numEnd: 2600 },
  { street: 'Rua Fernandes de Barros', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-390', lat: -25.4235, lng: -49.2538 },
  { street: 'Rua Schiller', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-240', lat: -25.4274, lng: -49.2545 },
  { street: 'Av. Agostinho Leão Júnior', neighborhood: 'Alto da Glória', city: 'Curitiba', cep: '80030-110', lat: -25.4222, lng: -49.2618 },
  { street: 'Rua Alberto Bolliger', neighborhood: 'Juvevê', city: 'Curitiba', cep: '80030-280', lat: -25.4148, lng: -49.2588 },

  // Demais vias centrais e de referência em Curitiba & RMC
  { street: 'Av. do Batel', neighborhood: 'Batel', city: 'Curitiba', cep: '80420-090', lat: -25.4422, lng: -49.2845 },
  { street: 'Rua XV de Novembro', neighborhood: 'Centro', city: 'Curitiba', cep: '80020-310', lat: -25.4296, lng: -49.2713, numStart: 1, numEnd: 1350 },
  { street: 'Rua XV de Novembro', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80045-340', lat: -25.4282, lng: -49.2565, numStart: 1351, numEnd: 3200 },
  { street: 'Rua Marechal Deodoro', neighborhood: 'Centro', city: 'Curitiba', cep: '80010-010', lat: -25.4305, lng: -49.2725, numStart: 1, numEnd: 1150 },
  { street: 'Rua Marechal Deodoro', neighborhood: 'Alto da XV', city: 'Curitiba', cep: '80060-010', lat: -25.4302, lng: -49.2572, numStart: 1151, numEnd: 2800 },
  { street: 'Rua Brasílio Itiberê', neighborhood: 'Rebouças', city: 'Curitiba', cep: '80215-140', lat: -25.4472, lng: -49.2662, numStart: 1, numEnd: 2400 },
  { street: 'Rua Brasílio Itiberê', neighborhood: 'Água Verde', city: 'Curitiba', cep: '80240-060', lat: -25.4518, lng: -49.2865, numStart: 2401, numEnd: 4800 },
  { street: 'Av. Silva Jardim', neighborhood: 'Rebouças', city: 'Curitiba', cep: '80230-000', lat: -25.4430, lng: -49.2760, numStart: 1, numEnd: 2100 },
  { street: 'Av. Silva Jardim', neighborhood: 'Água Verde', city: 'Curitiba', cep: '80240-020', lat: -25.4478, lng: -49.2895, numStart: 2101, numEnd: 4600 },
  { street: 'Rua João Negrão', neighborhood: 'Centro', city: 'Curitiba', cep: '80010-200', lat: -25.4332, lng: -49.2675, numStart: 1, numEnd: 750 },
  { street: 'Rua João Negrão', neighborhood: 'Rebouças', city: 'Curitiba', cep: '80230-150', lat: -25.4418, lng: -49.2642, numStart: 751, numEnd: 2500 },
  { street: 'Rua Padre Anchieta', neighborhood: 'Mercês', city: 'Curitiba', cep: '80410-030', lat: -25.4322, lng: -49.2875, numStart: 1, numEnd: 1350 },
  { street: 'Rua Padre Anchieta', neighborhood: 'Bigorrilho', city: 'Curitiba', cep: '80430-060', lat: -25.4327, lng: -49.2981, numStart: 1351, numEnd: 3200 },
  { street: 'Rua Augusto Stresser', neighborhood: 'Alto da Glória', city: 'Curitiba', cep: '80030-340', lat: -25.4192, lng: -49.2602, numStart: 1, numEnd: 850 },
  { street: 'Rua Augusto Stresser', neighborhood: 'Juvevê', city: 'Curitiba', cep: '80030-340', lat: -25.4150, lng: -49.2577, numStart: 851, numEnd: 2400 },
  { street: 'Av. Prefeito Erasto Gaertner', neighborhood: 'Bacacheri', city: 'Curitiba', cep: '82510-160', lat: -25.3944, lng: -49.2392 },
  { street: 'Av. Nossa Senhora de Lourdes', neighborhood: 'Jardim das Américas', city: 'Curitiba', cep: '81530-020', lat: -25.4573, lng: -49.2305 },
  { street: 'Rua Izaac Ferreira da Cruz', neighborhood: 'Sítio Cercado', city: 'Curitiba', cep: '81900-000', lat: -25.5347, lng: -49.2683 },
  { street: 'Rua Eduardo Sprada', neighborhood: 'Campo Comprido', city: 'Curitiba', cep: '81210-370', lat: -25.4452, lng: -49.3358, numStart: 1, numEnd: 3500 },
  { street: 'Rua Eduardo Sprada', neighborhood: 'CIC', city: 'Curitiba', cep: '81210-370', lat: -25.4569, lng: -49.3481, numStart: 3501, numEnd: 8000 },
  { street: 'Av. Cândido de Abreu', neighborhood: 'Centro Cívico', city: 'Curitiba', cep: '80530-000', lat: -25.4168, lng: -49.2684 },
  { street: 'Av. Visconde de Guarapuava', neighborhood: 'Centro', city: 'Curitiba', cep: '80060-060', lat: -25.4368, lng: -49.2698, numStart: 1, numEnd: 3600 },
  { street: 'Av. Visconde de Guarapuava', neighborhood: 'Batel', city: 'Curitiba', cep: '80250-220', lat: -25.4418, lng: -49.2828, numStart: 3601, numEnd: 5600 },
  { street: 'Rua Joinville', neighborhood: 'Centro', city: 'São José dos Pinhais', cep: '83005-550', lat: -25.5345, lng: -49.2054 },
  { street: 'Av. das Torres', neighborhood: 'Afonso Pena', city: 'São José dos Pinhais', cep: '83045-000', lat: -25.5174, lng: -49.1932 },
  { street: 'Estrada da Ribeira', neighborhood: 'Maracanã', city: 'Colombo', cep: '83408-000', lat: -25.3442, lng: -49.1886 },
  { street: 'Av. Camilo di Lellis', neighborhood: 'Centro', city: 'Pinhais', cep: '83323-000', lat: -25.4429, lng: -49.1922 },
  { street: 'Av. das Araucárias', neighborhood: 'Centro', city: 'Araucária', cep: '83701-000', lat: -25.5858, lng: -49.4015 },
];

export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function expandCuritibaAliases(raw: string): string {
  return raw
    .replace(/\balto\s+da\s+15\b/gi, 'Alto da XV')
    .replace(/\b15\s+de\s+novembro\b/gi, 'XV de Novembro')
    .replace(/\brua\s+15\b/gi, 'Rua XV')
    .replace(/\bcidade\s+industrial\b/gi, 'CIC');
}

export function normalizeNeighborhoodAlias(raw: string): string {
  let n = normalizeText(raw).replace(/\s+/g, ' ');
  if (!n) return '';
  if (n === 'alto da 15' || n === 'alto do xv' || n === 'alto da xv') return 'alto da xv';
  if (n === 'champagnat') return 'bigorrilho';
  if (n === 'cidade industrial' || n === 'cidade industrial de curitiba') return 'cic';
  if (n === 'sao francisco') return 'sao francisco';
  if (n === 'alto da gloria') return 'alto da gloria';
  if (n === 'centro civico') return 'centro civico';
  return n;
}

export function neighborhoodsEquivalent(a?: string, b?: string): boolean {
  const na = normalizeNeighborhoodAlias(a || '');
  const nb = normalizeNeighborhoodAlias(b || '');
  if (!na || !nb) return false;
  if (na === nb) return true;
  if ((na === 'bigorrilho' || na === 'champagnat') && (nb === 'bigorrilho' || nb === 'champagnat')) {
    return true;
  }
  return false;
}

const CURITIBA_NEIGHBORHOOD_CENTROIDS: Record<string, { lat: number; lng: number; official: string }> = {
  'centro': { lat: -25.4329, lng: -49.2713, official: 'Centro' },
  'alto da xv': { lat: -25.4282, lng: -49.2565, official: 'Alto da XV' },
  'alto da gloria': { lat: -25.4202, lng: -49.2625, official: 'Alto da Glória' },
  'juveve': { lat: -25.4138, lng: -49.2572, official: 'Juvevê' },
  'cabral': { lat: -25.4055, lng: -49.2528, official: 'Cabral' },
  'hugo lange': { lat: -25.4198, lng: -49.2478, official: 'Hugo Lange' },
  'jardim social': { lat: -25.4178, lng: -49.2392, official: 'Jardim Social' },
  'cristo rei': { lat: -25.4376, lng: -49.2478, official: 'Cristo Rei' },
  'jardim botanico': { lat: -25.4422, lng: -49.2422, official: 'Jardim Botânico' },
  'reboucas': { lat: -25.4455, lng: -49.2685, official: 'Rebouças' },
  'batel': { lat: -25.4422, lng: -49.2845, official: 'Batel' },
  'agua verde': { lat: -25.4552, lng: -49.2886, official: 'Água Verde' },
  'vila izabel': { lat: -25.4582, lng: -49.2985, official: 'Vila Izabel' },
  'seminario': { lat: -25.4465, lng: -49.2985, official: 'Seminário' },
  'bigorrilho': { lat: -25.4327, lng: -49.2981, official: 'Bigorrilho' },
  'merces': { lat: -25.4252, lng: -49.2895, official: 'Mercês' },
  'sao francisco': { lat: -25.4248, lng: -49.2775, official: 'São Francisco' },
  'centro civico': { lat: -25.4168, lng: -49.2684, official: 'Centro Cívico' },
  'bom retiro': { lat: -25.4125, lng: -49.2785, official: 'Bom Retiro' },
  'ahu': { lat: -25.4048, lng: -49.2635, official: 'Ahú' },
  'sao lourenco': { lat: -25.3945, lng: -49.2625, official: 'São Lourenço' },
  'boa vista': { lat: -25.3886, lng: -49.2478, official: 'Boa Vista' },
  'bacacheri': { lat: -25.3944, lng: -49.2342, official: 'Bacacheri' },
  'taruma': { lat: -25.4242, lng: -49.2245, official: 'Tarumã' },
  'bairro alto': { lat: -25.4185, lng: -49.2082, official: 'Bairro Alto' },
  'capao da imbuia': { lat: -25.4352, lng: -49.2185, official: 'Capão da Imbuia' },
  'cajuru': { lat: -25.4485, lng: -49.2145, official: 'Cajuru' },
  'jardim das americas': { lat: -25.4573, lng: -49.2305, official: 'Jardim das Américas' },
  'guabirotuba': { lat: -25.4595, lng: -49.2435, official: 'Guabirotuba' },
  'prado velho': { lat: -25.4562, lng: -49.2562, official: 'Prado Velho' },
  'parolin': { lat: -25.4585, lng: -49.2655, official: 'Parolin' },
  'guaira': { lat: -25.4685, lng: -49.2755, official: 'Guaíra' },
  'portao': { lat: -25.4765, lng: -49.2915, official: 'Portão' },
  'santa quiteria': { lat: -25.4625, lng: -49.3085, official: 'Santa Quitéria' },
  'fazendinha': { lat: -25.4785, lng: -49.3225, official: 'Fazendinha' },
  'novo mundo': { lat: -25.4902, lng: -49.2932, official: 'Novo Mundo' },
  'lindoia': { lat: -25.4815, lng: -49.2765, official: 'Lindóia' },
  'fanny': { lat: -25.4812, lng: -49.2655, official: 'Fanny' },
  'hauer': { lat: -25.4795, lng: -49.2485, official: 'Hauer' },
  'boqueirao': { lat: -25.4952, lng: -49.2394, official: 'Boqueirão' },
  'xaxim': { lat: -25.5055, lng: -49.2625, official: 'Xaxim' },
  'capao raso': { lat: -25.5025, lng: -49.2948, official: 'Capão Raso' },
  'pinheirinho': { lat: -25.5155, lng: -49.2958, official: 'Pinheirinho' },
  'sitio cercado': { lat: -25.5347, lng: -49.2683, official: 'Sítio Cercado' },
  'alto boqueirao': { lat: -25.5245, lng: -49.2425, official: 'Alto Boqueirão' },
  'uberaba': { lat: -25.4835, lng: -49.2185, official: 'Uberaba' },
  'cic': { lat: -25.4785, lng: -49.3425, official: 'CIC' },
  'campo comprido': { lat: -25.4452, lng: -49.3358, official: 'Campo Comprido' },
  'mossungue': { lat: -25.4365, lng: -49.3185, official: 'Mossunguê' },
  'campina do siqueira': { lat: -25.4385, lng: -49.3055, official: 'Campina do Siqueira' },
  'santa felicidade': { lat: -25.4018, lng: -49.3274, official: 'Santa Felicidade' },
  'vista alegre': { lat: -25.4112, lng: -49.3025, official: 'Vista Alegre' },
  'pilarzinho': { lat: -25.3945, lng: -49.2765, official: 'Pilarzinho' },
  'abranches': { lat: -25.3825, lng: -49.2695, official: 'Abranches' },
  'tingui': { lat: -25.3845, lng: -49.2345, official: 'Tingui' },
  'atuba': { lat: -25.3885, lng: -49.2085, official: 'Atuba' },
  'barigui': { lat: -25.4245, lng: -49.3095, official: 'Santo Inácio' },
  'santo inacio': { lat: -25.4245, lng: -49.3145, official: 'Santo Inácio' },
  'orleans': { lat: -25.4285, lng: -49.3385, official: 'Orleans' },
  'sao braz': { lat: -25.4175, lng: -49.3485, official: 'São Braz' },
  'umbara': { lat: -25.5655, lng: -49.2885, official: 'Umbará' },
  'ganchinho': { lat: -25.5585, lng: -49.2615, official: 'Ganchinho' },
  'tatuquara': { lat: -25.5525, lng: -49.3365, official: 'Tatuquara' },
  'campo de santana': { lat: -25.5745, lng: -49.3245, official: 'Campo de Santana' },
};

const RMC_CITY_CENTROIDS: Record<string, { lat: number; lng: number; official?: string }> = {
  'curitiba': { lat: -25.4329, lng: -49.2713, official: 'Curitiba' },
  'sao jose dos pinhais': { lat: -25.5345, lng: -49.2054, official: 'São José dos Pinhais' },
  'colombo': { lat: -25.3442, lng: -49.1886, official: 'Colombo' },
  'pinhais': { lat: -25.4429, lng: -49.1922, official: 'Pinhais' },
  'araucaria': { lat: -25.5858, lng: -49.4015, official: 'Araucária' },
  'fazenda rio grande': { lat: -25.6545, lng: -49.3085, official: 'Fazenda Rio Grande' },
  'almirante tamandare': { lat: -25.3245, lng: -49.3055, official: 'Almirante Tamandaré' },
  'campo largo': { lat: -25.4585, lng: -49.5275, official: 'Campo Largo' },
  'piraquara': { lat: -25.4425, lng: -49.0625, official: 'Piraquara' },
  'campina grande do sul': { lat: -25.3055, lng: -49.0545, official: 'Campina Grande do Sul' },
  'quatro barras': { lat: -25.3675, lng: -49.0765, official: 'Quatro Barras' },
  'bocaiuva do sul': { lat: -25.2061, lng: -49.1142, official: 'Bocaiúva do Sul' },
  'rio branco do sul': { lat: -25.1892, lng: -49.3142, official: 'Rio Branco do Sul' },
  'itaperucu': { lat: -25.2219, lng: -49.3458, official: 'Itaperuçu' },
};

function getNeighborhoodCentroidFallback(neighborhood?: string, city?: string): { lat: number; lng: number } | null {
  const normN = normalizeNeighborhoodAlias(neighborhood || '');
  const normC = normalizeText(city || 'curitiba');
  if (normC === 'curitiba' && normN && CURITIBA_NEIGHBORHOOD_CENTROIDS[normN]) {
    const c = CURITIBA_NEIGHBORHOOD_CENTROIDS[normN];
    return { lat: c.lat, lng: c.lng };
  }
  if (normC && RMC_CITY_CENTROIDS[normC] && normC !== 'curitiba') {
    return RMC_CITY_CENTROIDS[normC];
  }
  return null;
}

const STREET_PREFIXES = new Set([
  'rua',
  'r',
  'av',
  'avenida',
  'al',
  'alameda',
  'tv',
  'travessa',
  'pca',
  'praca',
  'est',
  'estrada',
  'rod',
  'rodovia',
  'largo',
  'via',
  'jardinete',
]);

export function normalizeStreetKey(rawStreet: string): string {
  const expanded = expandCuritibaAliases(rawStreet);
  const cleaned = normalizeText(expanded)
    .replace(/[.,;:/\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned.split(' ').filter(Boolean);
  while (tokens.length > 1 && STREET_PREFIXES.has(tokens[0])) {
    tokens.shift();
  }
  return tokens.join(' ');
}

const KNOWN_CITIES_REGEX =
  /\b(S[ãa]o Jos[ée] dos Pinhais|Colombo|Pinhais|Arauc[áa]ria|Fazenda Rio Grande|Almirante Tamandar[ée]|Campo Largo|Piraquara|Campina Grande do Sul|Quatro Barras|Bocai[úu]va do Sul|Rio Branco do Sul|Itaperu[çc]u|Curitiba)\b/i;

function extractInlineNeighborhoodFromSuffix(raw: string): {
  cleanedStreet: string;
  inlineNeighborhood: string;
  inlineCity: string;
} {
  let working = expandCuritibaAliases(raw).trim();
  let inlineCity = '';
  const cityMatch = working.match(
    new RegExp(`(?:,|\\s[-–—]\\s|\\s)\\s*(${KNOWN_CITIES_REGEX.source})\\s*$`, 'i')
  );
  if (cityMatch) {
    inlineCity = cityMatch[1].trim();
    working = working.slice(0, cityMatch.index).replace(/[,\s–—-]+$/, '').trim();
  }

  let inlineNeighborhood = '';
  // Match trailing "(Bairro)"
  const parenMatch = working.match(/\(([^()]{3,40})\)\s*$/);
  if (parenMatch) {
    const cand = normalizeNeighborhoodAlias(parenMatch[1]);
    if (CURITIBA_NEIGHBORHOOD_CENTROIDS[cand]) {
      inlineNeighborhood = CURITIBA_NEIGHBORHOOD_CENTROIDS[cand].official;
      working = working.slice(0, parenMatch.index).replace(/[,\s–—-]+$/, '').trim();
    }
  }

  // Match trailing " - Bairro" or ", Bairro" when it's not a pure street number
  const sepMatch = working.match(/^(.*?)\s*(?:[-–—]+|,)\s*([a-zA-ZÀ-ÿ0-9\s]{3,45})\s*$/);
  if (sepMatch && !/^\d+[a-zA-Z]?$/.test(sepMatch[2].trim())) {
    const rawSeg = sepMatch[2].trim();
    const normSeg = normalizeNeighborhoodAlias(rawSeg);
    const matchesKnown = Boolean(CURITIBA_NEIGHBORHOOD_CENTROIDS[normSeg]);
    const explicitDash = /\s[-–—]+\s*[^,]+$/.test(working);
    if (matchesKnown || (explicitDash && sepMatch[1].trim().length >= 4 && !/^(casa|ap|apto|bloco|loja|sala|fundos)\b/i.test(rawSeg))) {
      inlineNeighborhood = matchesKnown ? CURITIBA_NEIGHBORHOOD_CENTROIDS[normSeg].official : rawSeg;
      working = sepMatch[1].replace(/[,\s–—-]+$/, '').trim();
    }
  }

  return { cleanedStreet: working, inlineNeighborhood, inlineCity };
}

export function parseStreetAndNumber(query: string): {
  textPart: string;
  numberPart: string;
  numericNumber: number | null;
} {
  const { cleanedStreet } = extractInlineNeighborhoodFromSuffix(query);
  // Strip optional trailing "— Bairro, Cidade" or ", Curitiba"
  const cityStripSrc = KNOWN_CITIES_REGEX.source;
  const cleaned = cleanedStreet
    .replace(new RegExp(`\\s*[—–]\\s*(?:${cityStripSrc}).*$`, 'i'), '')
    .replace(new RegExp(`,\\s*(?:${cityStripSrc})\\s*$`, 'i'), '')
    .trim();

  // Match "Rua X, 250", "Rua X nº 250", "Rua X 250", "Rua X, 250 - Centro"
  const match = cleaned.match(/^(.*?)(?:[,\s]+(?:n[º°.]?\s*)?)(\d{1,5}[a-zA-Z]?)(?:\s*[,-].*)?$/i);
  if (match && match[1].trim().length >= 3) {
    const numberPart = match[2].trim();
    const numVal = parseInt(numberPart, 10);
    return {
      textPart: match[1].replace(/[,\s]+$/, '').trim(),
      numberPart,
      numericNumber: Number.isNaN(numVal) ? null : numVal,
    };
  }
  return { textPart: cleaned, numberPart: '', numericNumber: null };
}

function matchesViaCepComplemento(complemento: string, num: number | null): { matched: boolean; exact: boolean } {
  if (num === null) return { matched: false, exact: false };
  const c = normalizeText(complemento || '');
  if (!c) return { matched: true, exact: false };

  // Parity check if specified
  if (c.includes('lado impar') && num % 2 === 0) return { matched: false, exact: false };
  if (c.includes('lado par') && num % 2 !== 0) return { matched: false, exact: false };

  // "de X a Y"
  const rangeMatch = c.match(/de\s+(\d+)\s+a\s+(\d+)/);
  if (rangeMatch) {
    const min = parseInt(rangeMatch[1], 10);
    const max = parseInt(rangeMatch[2], 10);
    const inside = num >= min && num <= max;
    return { matched: inside, exact: inside };
  }

  // "ate X"
  const uptoMatch = c.match(/ate\s+(\d+)/);
  if (uptoMatch) {
    const max = parseInt(uptoMatch[1], 10);
    const inside = num <= max;
    return { matched: inside, exact: inside };
  }

  // "de X ao fim"
  const fromMatch = c.match(/de\s+(\d+)\s+ao\s+fim/);
  if (fromMatch) {
    const min = parseInt(fromMatch[1], 10);
    const inside = num >= min;
    return { matched: inside, exact: inside };
  }

  return { matched: true, exact: false };
}

export async function saveStreetNeighborhoodOverride(params: {
  street: string;
  number?: string;
  neighborhood: string;
  city?: string;
  cep?: string;
  lat?: number | null;
  lng?: number | null;
  userId?: number | null;
}) {
  const parsed = parseStreetAndNumber(params.street);
  const streetDisplay = parsed.textPart || params.street.trim();
  const streetKey = normalizeStreetKey(streetDisplay);
  const streetNumber = String(params.number ?? parsed.numberPart ?? '').trim();
  const neighborhood = params.neighborhood.trim();
  const city = String(params.city || 'Curitiba').trim() || 'Curitiba';
  const cep = String(params.cep || '').trim();
  const nowIso = new Date().toISOString();

  const existing = await db
    .select()
    .from(addressNeighborhoodOverrides)
    .where(
      and(
        eq(addressNeighborhoodOverrides.street_key, streetKey),
        eq(addressNeighborhoodOverrides.street_number, streetNumber),
        ilike(addressNeighborhoodOverrides.city, city)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    const [updated] = await db
      .update(addressNeighborhoodOverrides)
      .set({
        street_display: streetDisplay,
        neighborhood,
        city,
        cep: cep || existing[0].cep,
        lat: params.lat ?? existing[0].lat,
        lng: params.lng ?? existing[0].lng,
        updated_by_user_id: params.userId ?? existing[0].updated_by_user_id,
        updated_at: nowIso,
      })
      .where(eq(addressNeighborhoodOverrides.id, existing[0].id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(addressNeighborhoodOverrides)
    .values({
      street_key: streetKey,
      street_display: streetDisplay,
      street_number: streetNumber,
      neighborhood,
      city,
      cep,
      lat: params.lat ?? null,
      lng: params.lng ?? null,
      updated_by_user_id: params.userId ?? null,
      updated_at: nowIso,
    })
    .returning();
  return created;
}

const CURITIBA_VIEWBOX = '-49.68,-25.05,-48.88,-25.82';
const NOMINATIM_HEADERS = {
  'User-Agent': 'SuperExpressMotoboy/1.0 (dispatch@superexpress.local)',
  'Accept-Language': 'pt-BR,pt;q=0.9',
};

function extractCepDigits(raw?: string): string {
  if (!raw) return '';
  const match = raw.match(/\b(\d{5})-?(\d{3})\b/);
  if (match) return `${match[1]}${match[2]}`;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 8 ? digits : '';
}

function formatCep(digits: string): string {
  const d = digits.replace(/\D/g, '');
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : digits;
}

const FAKE_PICKUP_LAT = -25.4372;
const FAKE_PICKUP_LNG = -49.27;
const FAKE_DELIVERY_LAT = -25.4422;
const FAKE_DELIVERY_LNG = -49.2845;

export function isGenericCenterCoord(lat: number, lng: number): boolean {
  return (
    (Math.abs(lat - CURITIBA_CENTER_LAT) < 0.0005 && Math.abs(lng - CURITIBA_CENTER_LNG) < 0.0005) ||
    (Math.abs(lat - FAKE_PICKUP_LAT) < 0.0005 && Math.abs(lng - FAKE_PICKUP_LNG) < 0.0005)
  );
}

export function isFakeDeliveryDefaultCoord(lat: number, lng: number): boolean {
  return Math.abs(lat - FAKE_DELIVERY_LAT) < 0.0005 && Math.abs(lng - FAKE_DELIVERY_LNG) < 0.0005;
}

export function isHardcodedCentroidCoord(lat: number, lng: number): boolean {
  for (const c of Object.values(CURITIBA_NEIGHBORHOOD_CENTROIDS)) {
    if (Math.abs(lat - c.lat) < 0.00025 && Math.abs(lng - c.lng) < 0.00025) {
      return true;
    }
  }
  for (const c of Object.values(RMC_CITY_CENTROIDS)) {
    if (Math.abs(lat - c.lat) < 0.00025 && Math.abs(lng - c.lng) < 0.00025) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the coordinate is missing, invalid, outside Curitiba/RMC (> 75km),
 * matches one of the legacy fake defaults (-25.4372/-49.27 or -25.4422/-49.2845),
 * or sits on a hardcoded neighborhood centroid when an actual street address is present.
 */
export function isApproximateOrFakeCoord(
  lat: number | null | undefined,
  lng: number | null | undefined,
  neighborhood?: string | null,
  hasStreetAddress = true
): boolean {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return true;
  }
  if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) {
    return true;
  }
  if (haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG) > 75) {
    return true;
  }
  const normNb = normalizeNeighborhoodAlias(neighborhood || '');
  if (isGenericCenterCoord(lat, lng)) {
    if (hasStreetAddress || normNb !== 'centro') return true;
  }
  if (isFakeDeliveryDefaultCoord(lat, lng)) {
    if (hasStreetAddress || normNb !== 'batel') return true;
  }
  if (hasStreetAddress && isHardcodedCentroidCoord(lat, lng)) {
    return true;
  }
  return false;
}

function isAddressTextSpecific(address?: string | null): boolean {
  const clean = String(address || '').trim();
  return clean.length >= 3;
}

interface ArcGisCandidateResult {
  lat: number;
  lng: number;
  score: number;
  addrType: string;
  precision: 'exact' | 'street' | 'approximate';
  stAddr: string;
  neighborhood: string;
  city: string;
  cep: string;
  matchAddr: string;
  distCenterKm: number;
}

const ARCGIS_EXACT_TYPES = new Set(['PointAddress', 'Subaddress', 'StreetAddress']);
const ARCGIS_STREET_TYPES = new Set(['StreetInt', 'StreetName', 'POI']);
const arcgisCache = new Map<string, { items: ArcGisCandidateResult[]; savedAt: number }>();

async function queryArcGis(queryText: string, timeoutMs = 3000): Promise<ArcGisCandidateResult[]> {
  const clean = queryText.replace(/\s+/g, ' ').trim();
  if (clean.length < 3) return [];

  const cacheKey = normalizeText(clean);
  const cached = arcgisCache.get(cacheKey);
  if (cached && Date.now() - cached.savedAt < 10 * 60_000) {
    return cached.items;
  }

  try {
    const params = new URLSearchParams({
      SingleLine: clean,
      countryCode: 'BRA',
      location: `${CURITIBA_CENTER_LNG},${CURITIBA_CENTER_LAT}`,
      searchExtent: '-49.70,-25.75,-48.85,-25.05',
      outFields: 'Addr_type,StAddr,Nbrhd,City,Postal,Subregion,Region,Match_addr',
      maxLocations: '6',
      f: 'json',
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const resp = await fetch(
      `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?${params.toString()}`,
      { signal: controller.signal }
    );
    clearTimeout(timeout);
    if (!resp.ok) return [];
    const data = (await resp.json()) as any;
    const rawCandidates = Array.isArray(data?.candidates) ? data.candidates : [];

    const parsed: ArcGisCandidateResult[] = [];
    for (const c of rawCandidates) {
      const lat = Number(c?.location?.y);
      const lng = Number(c?.location?.x);
      const score = Number(c?.score || 0);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || score < 72) continue;

      const distCenterKm = haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG);
      if (distCenterKm > 65) continue;

      const attrs = c?.attributes || {};
      const addrType = String(attrs.Addr_type || '').trim();
      let precision: 'exact' | 'street' | 'approximate' = 'approximate';
      if (ARCGIS_EXACT_TYPES.has(addrType)) precision = 'exact';
      else if (ARCGIS_STREET_TYPES.has(addrType)) precision = 'street';

      parsed.push({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        score,
        addrType,
        precision,
        stAddr: String(attrs.StAddr || '').trim(),
        neighborhood: String(attrs.Nbrhd || '').trim(),
        city: String(attrs.City || '').trim(),
        cep: String(attrs.Postal || '').trim(),
        matchAddr: String(attrs.Match_addr || c?.address || '').trim(),
        distCenterKm: Number(distCenterKm.toFixed(2)),
      });
    }

    if (arcgisCache.size > 400) {
      const firstKey = arcgisCache.keys().next().value;
      if (firstKey) arcgisCache.delete(firstKey);
    }
    arcgisCache.set(cacheKey, { items: parsed, savedAt: Date.now() });
    return parsed;
  } catch {
    return [];
  }
}

function arcGisMatchesNeighborhoodAndCity(
  cand: ArcGisCandidateResult,
  targetNeighborhood: string,
  targetCity: string
): boolean {
  const normTargetCity = normalizeText(targetCity);
  const normCandCity = normalizeText(cand.city);
  if (normTargetCity && normCandCity && normTargetCity !== normCandCity) {
    return false;
  }

  const normTargetNb = normalizeNeighborhoodAlias(targetNeighborhood);
  if (!normTargetNb) return true;

  const normCandNb = normalizeNeighborhoodAlias(cand.neighborhood);
  if (normCandNb) {
    if (neighborhoodsEquivalent(normCandNb, normTargetNb)) return true;
    // ArcGIS sometimes puts city name or "Administração Regional..." in Nbrhd
    const isGenericDistrict =
      normCandNb === normCandCity ||
      normCandNb.includes('administracao') ||
      normCandNb.includes('regional') ||
      normCandNb === 'curitiba';
    if (!isGenericDistrict) {
      return false;
    }
  }

  // If ArcGIS didn't return a specific neighborhood name, check proximity to Curitiba neighborhood centroid
  if ((!normTargetCity || normTargetCity === 'curitiba') && CURITIBA_NEIGHBORHOOD_CENTROIDS[normTargetNb]) {
    const cent = CURITIBA_NEIGHBORHOOD_CENTROIDS[normTargetNb];
    const distToNbKm = haversineKm(cand.lat, cand.lng, cent.lat, cent.lng);
    if (distToNbKm > 4.8) return false;
  }
  return true;
}

function scoreArcGisCandidate(
  cand: ArcGisCandidateResult,
  streetKey: string,
  numberPart: string,
  targetNeighborhood: string,
  targetCity: string,
  cepDigits: string
): number {
  let s = cand.score;
  if (cand.precision === 'exact') s += 120;
  else if (cand.precision === 'street') s += 55;
  else s -= 200;

  if (streetKey) {
    const candSk = normalizeStreetKey(cand.stAddr || cand.matchAddr);
    if (candSk === streetKey) s += 60;
    else if (candSk && (candSk.includes(streetKey) || streetKey.includes(candSk))) s += 25;
  }
  if (numberPart) {
    const candParsed = parseStreetAndNumber(cand.stAddr || cand.matchAddr);
    if (candParsed.numberPart && candParsed.numberPart.toLowerCase() === numberPart.toLowerCase()) {
      s += 75;
    }
  }
  if (cepDigits && extractCepDigits(cand.cep) === cepDigits) {
    s += 55;
  }
  if (targetNeighborhood) {
    if (cand.neighborhood && neighborhoodsEquivalent(cand.neighborhood, targetNeighborhood)) {
      s += 70;
    } else if (!arcGisMatchesNeighborhoodAndCity(cand, targetNeighborhood, targetCity)) {
      s -= 180;
    }
  }
  if (targetCity && cand.city) {
    if (normalizeText(cand.city) === normalizeText(targetCity)) s += 35;
    else s -= 150;
  }
  return s;
}

async function fetchViaCepByCode(cepDigits: string): Promise<{
  logradouro: string;
  bairro: string;
  localidade: string;
  uf: string;
  cep: string;
} | null> {
  if (cepDigits.length !== 8) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2200);
    const resp = await fetch(`https://viacep.com.br/ws/${cepDigits}/json/`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const data = (await resp.json()) as any;
    if (!data || data.erro) return null;
    return {
      logradouro: String(data.logradouro || '').trim(),
      bairro: String(data.bairro || '').trim(),
      localidade: String(data.localidade || '').trim(),
      uf: String(data.uf || '').trim(),
      cep: String(data.cep || formatCep(cepDigits)).trim(),
    };
  } catch {
    return null;
  }
}

async function queryNominatim(params: URLSearchParams, timeoutMs = 2800): Promise<any[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const resp = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: NOMINATIM_HEADERS,
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return [];
    const data = (await resp.json()) as any;
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function isNominatimStreetLevelResult(item: any): boolean {
  const cls = String(item?.class || item?.category || '').toLowerCase();
  const type = String(item?.type || '').toLowerCase();
  const addr = item?.address || {};
  const hasRoad = Boolean(addr.road || addr.pedestrian || addr.residential || addr.footway);
  if (addr.house_number && hasRoad) return true;
  if (cls === 'highway' || cls === 'building' || cls === 'place' && type === 'house') return true;
  if (cls === 'amenity' || cls === 'shop' || cls === 'office' || cls === 'tourism') return hasRoad;
  if (cls === 'boundary' || type === 'administrative' || type === 'suburb' || type === 'neighbourhood' || type === 'city' || type === 'town' || type === 'municipality') {
    return false;
  }
  return hasRoad;
}

export async function searchOpenStreetMapAddresses(
  rawQuery: string,
  options?: { cep?: string; neighborhood?: string; city?: string }
): Promise<GeocodeSuggestion[]> {
  const qRaw = expandCuritibaAliases(rawQuery.trim());
  const explicitCep = extractCepDigits(options?.cep);
  const inlineCep = extractCepDigits(qRaw);
  const cepDigits = explicitCep || inlineCep;
  const formattedCep = cepDigits ? formatCep(cepDigits) : '';

  // Strip inline CEP from the street query so it doesn't break street/number parsing
  let q = qRaw
    .replace(/\bcep[:\s-]*\d{5}-?\d{3}\b/gi, '')
    .replace(/\b\d{5}-?\d{3}\b/g, '')
    .replace(/[,\s]+$/, '')
    .trim();

  const inlineCtx = extractInlineNeighborhoodFromSuffix(q);

  // If user searched with a CEP, resolve official street/neighborhood/city from ViaCEP first
  let exactViaCep: Awaited<ReturnType<typeof fetchViaCepByCode>> = null;
  if (cepDigits) {
    exactViaCep = await fetchViaCepByCode(cepDigits);
    if (exactViaCep?.logradouro && q.length < 3) {
      q = exactViaCep.logradouro;
    }
  }

  if (q.length < 3 && !exactViaCep) return [];

  const parsedStreet = parseStreetAndNumber(q || exactViaCep?.logradouro || '');
  const textPart = parsedStreet.textPart || exactViaCep?.logradouro || q;
  const numberPart = parsedStreet.numberPart;
  const numericNumber = parsedStreet.numericNumber;
  const streetKey = normalizeStreetKey(textPart);
  const normQuery = normalizeText(textPart);
  const queryTokens = normQuery
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STREET_PREFIXES.has(t));

  const wholeQueryCityMatch =
    !/^(?:rua|r\.?|av\.?|avenida|al\.?|alameda|tv\.?|travessa|est\.?|estrada|rod\.?|rodovia|pca|praca|largo)\b/i.test(
      q
    )
      ? q.match(new RegExp(`^\\s*(${KNOWN_CITIES_REGEX.source})\\s*$`, 'i'))?.[1] ?? ''
      : '';
  const effectiveCity =
    (options?.city || '').trim() ||
    exactViaCep?.localidade ||
    inlineCtx.inlineCity ||
    wholeQueryCityMatch;
  const effectiveNeighborhood =
    (options?.neighborhood || '').trim() ||
    exactViaCep?.bairro ||
    inlineCtx.inlineNeighborhood ||
    '';

  const filterNeighborhood = normalizeNeighborhoodAlias(effectiveNeighborhood);
  const filterCity = normalizeText(options?.city || inlineCtx.inlineCity || '');

  const results: GeocodeSuggestion[] = [];
  const seenKeys = new Set<string>();

  // 1. PRIORIDADE MÁXIMA: Correções/Exceções salvas no banco (Rua + Número -> Bairro/Pin confirmado)
  if (streetKey.length >= 3) {
    try {
      const overrideRows = await db
        .select()
        .from(addressNeighborhoodOverrides)
        .where(ilike(addressNeighborhoodOverrides.street_key, `%${streetKey}%`))
        .orderBy(desc(addressNeighborhoodOverrides.id))
        .limit(12);

      overrideRows.sort((a, b) => {
        const aExactNum = numberPart && a.street_number === numberPart ? 2 : a.street_number === '' ? 1 : 0;
        const bExactNum = numberPart && b.street_number === numberPart ? 2 : b.street_number === '' ? 1 : 0;
        if (aExactNum !== bExactNum) return bExactNum - aExactNum;
        if (filterNeighborhood) {
          const aN = neighborhoodsEquivalent(a.neighborhood, filterNeighborhood) ? 1 : 0;
          const bN = neighborhoodsEquivalent(b.neighborhood, filterNeighborhood) ? 1 : 0;
          if (aN !== bN) return bN - aN;
        }
        const aExactKey = a.street_key === streetKey ? 1 : 0;
        const bExactKey = b.street_key === streetKey ? 1 : 0;
        return bExactKey - aExactKey;
      });

      for (const ov of overrideRows) {
        if (ov.street_number && numberPart && ov.street_number !== numberPart) {
          continue;
        }
        if (filterNeighborhood && !neighborhoodsEquivalent(ov.neighborhood, filterNeighborhood)) {
          continue;
        }
        const effectiveNumber = numberPart || ov.street_number;
        const streetWithNum = effectiveNumber ? `${ov.street_display}, ${effectiveNumber}` : ov.street_display;
        const key = `${normalizeStreetKey(ov.street_display)}|${normalizeNeighborhoodAlias(ov.neighborhood)}|${normalizeText(ov.city)}`;
        if (!seenKeys.has(key) && ov.lat != null && ov.lng != null && !isApproximateOrFakeCoord(ov.lat, ov.lng, ov.neighborhood, true)) {
          seenKeys.add(key);
          const distCenterKm = Number(haversineKm(ov.lat, ov.lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG).toFixed(2));
          results.push({
            id: `ov-${ov.id}-${effectiveNumber || '0'}`,
            street: streetWithNum,
            number: effectiveNumber,
            neighborhood: ov.neighborhood,
            city: ov.city,
            cep: ov.cep || formattedCep || '',
            lat: ov.lat,
            lng: ov.lng,
            display_label: `${streetWithNum}, ${ov.neighborhood}, ${ov.city}${ov.cep ? ` — CEP ${ov.cep}` : ''}`,
            detection_source: 'saved_override',
            coord_precision: 'exact',
            is_ambiguous: false,
            distance_to_center_km: distCenterKm,
          });
        }
      }
    } catch {
      // Non-fatal if DB lookup transiently fails
    }
  }

  // 2. Base estruturada de Curitiba (Nome da Rua + Faixa Numérica por Bairro)
  const catalogMatches: Array<{ item: CatalogStreet; index: number; distCenter: number; inRange: boolean; nearBorder: boolean }> = [];
  for (let i = 0; i < CURITIBA_RMC_CATALOG.length; i++) {
    const item = CURITIBA_RMC_CATALOG[i];
    const haystack = normalizeText(`${item.street} ${item.neighborhood} ${item.city} ${item.cep}`);
    const matches =
      queryTokens.length > 0 && queryTokens.every((token) => haystack.includes(token));
    if (!matches) continue;

    if (filterCity && normalizeText(item.city) !== filterCity) continue;

    const hasRange = item.numStart !== undefined && item.numEnd !== undefined;
    const inRange =
      numericNumber !== null && hasRange
        ? numericNumber >= item.numStart! && numericNumber <= item.numEnd!
        : false;
    const nearBorder =
      numericNumber !== null && hasRange && inRange
        ? Math.abs(numericNumber - item.numStart!) <= 45 || Math.abs(item.numEnd! - numericNumber) <= 45
        : false;
    const distCenter = haversineKm(item.lat, item.lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG);
    catalogMatches.push({ item, index: i, distCenter, inRange, nearBorder });
  }

  const streetNeighborhoodMap = new Map<string, Set<string>>();
  for (const m of catalogMatches) {
    const sk = normalizeStreetKey(m.item.street);
    if (!streetNeighborhoodMap.has(sk)) streetNeighborhoodMap.set(sk, new Set());
    streetNeighborhoodMap.get(sk)!.add(m.item.neighborhood);
  }

  const hasExactRangeMatch = catalogMatches.some((m) => m.inRange);
  catalogMatches.sort((a, b) => {
    if (filterNeighborhood) {
      const aN = neighborhoodsEquivalent(a.item.neighborhood, filterNeighborhood) ? 1 : 0;
      const bN = neighborhoodsEquivalent(b.item.neighborhood, filterNeighborhood) ? 1 : 0;
      if (aN !== bN) return bN - aN;
    }
    if (a.inRange !== b.inRange) return a.inRange ? -1 : 1;
    return a.distCenter - b.distCenter;
  });

  const catalogSuggestions: GeocodeSuggestion[] = [];
  const catalogSeen = new Set<string>();
  for (const m of catalogMatches) {
    const { item, index, inRange, nearBorder, distCenter } = m;
    const sk = normalizeStreetKey(item.street);
    const multiNeighborhoods = Array.from(streetNeighborhoodMap.get(sk) || []);
    const sameStreetHasExact =
      numericNumber !== null &&
      catalogMatches.some((other) => normalizeStreetKey(other.item.street) === sk && other.inRange);
    if (sameStreetHasExact && !inRange && item.numStart !== undefined && (!filterNeighborhood || !neighborhoodsEquivalent(item.neighborhood, filterNeighborhood))) {
      continue;
    }

    const streetWithNum = numberPart ? `${item.street}, ${numberPart}` : item.street;
    const key = `${sk}|${normalizeNeighborhoodAlias(item.neighborhood)}|${normalizeText(item.city)}`;
    if (!seenKeys.has(key) && !catalogSeen.has(key)) {
      catalogSeen.add(key);
      const isAmbiguous =
        !filterNeighborhood &&
        multiNeighborhoods.length > 1 &&
        (!hasExactRangeMatch || nearBorder || numericNumber === null);
      catalogSuggestions.push({
        id: `cat-${index}-${numberPart || '0'}`,
        street: streetWithNum,
        number: numberPart,
        neighborhood: item.neighborhood,
        city: item.city,
        cep: formattedCep || item.cep,
        lat: item.lat,
        lng: item.lng,
        display_label: `${streetWithNum}, ${item.neighborhood}, ${item.city}${item.cep ? ` — CEP ${item.cep}` : ''}`,
        detection_source: inRange
          ? 'official_street_number'
          : isAmbiguous
          ? 'center_tiebreak'
          : 'catalog',
        coord_precision: 'approximate',
        is_ambiguous: isAmbiguous,
        ambiguous_neighborhoods: multiNeighborhoods.length > 1 ? multiNeighborhoods : undefined,
        distance_to_center_km: Number(distCenter.toFixed(2)),
      });
    }
  }

  // 3. Base Correios/ViaCEP para Curitiba / cidade informada
  const cleanViaCepStreet = expandCuritibaAliases(textPart)
    .replace(/^(rua|r\.?|av\.?|avenida|alameda|al\.?|travessa|tv\.?)\s+/i, '')
    .replace(/[^a-zA-ZÀ-ÿ0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const viaCepPromise = (async (): Promise<GeocodeSuggestion[]> => {
    const mapped: GeocodeSuggestion[] = [];
    if (exactViaCep && (exactViaCep.logradouro || exactViaCep.bairro)) {
      const road = exactViaCep.logradouro || textPart;
      const streetWithNum = numberPart && !road.includes(numberPart) ? `${road}, ${numberPart}` : road;
      const cName = exactViaCep.localidade || effectiveCity || 'Curitiba';
      const bName = exactViaCep.bairro || effectiveNeighborhood || '';
      const cent = getNeighborhoodCentroidFallback(bName, cName);
      mapped.push({
        id: `viacep-exact-${exactViaCep.cep}-${numberPart || '0'}`,
        street: streetWithNum,
        number: numberPart,
        neighborhood: bName,
        city: cName,
        cep: exactViaCep.cep,
        lat: cent?.lat ?? CURITIBA_CENTER_LAT,
        lng: cent?.lng ?? CURITIBA_CENTER_LNG,
        display_label: `${streetWithNum}${bName ? `, ${bName}` : ''}, ${cName} — CEP ${exactViaCep.cep}`,
        detection_source: 'viacep',
        coord_precision: 'approximate',
        is_ambiguous: false,
      });
      return mapped;
    }

    if (cleanViaCepStreet.length < 4) return [];
    const targetViaCepCity = effectiveCity || 'Curitiba';
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2200);
      const resp = await fetch(
        `https://viacep.com.br/ws/PR/${encodeURIComponent(targetViaCepCity)}/${encodeURIComponent(cleanViaCepStreet)}/json/`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);
      if (!resp.ok) return [];
      const data = (await resp.json()) as Array<any>;
      if (!Array.isArray(data) || data.length === 0) return [];

      const viaNeighborhoods = Array.from(
        new Set(data.map((d) => String(d.bairro || '').trim()).filter(Boolean))
      );

      const scored = data
        .filter((d) => d.logradouro && d.bairro)
        .map((d) => {
          const check = matchesViaCepComplemento(String(d.complemento || ''), numericNumber);
          const nMatch = filterNeighborhood
            ? neighborhoodsEquivalent(String(d.bairro || ''), filterNeighborhood)
            : false;
          return { d, check, nMatch };
        })
        .sort((a, b) => {
          if (a.nMatch !== b.nMatch) return a.nMatch ? -1 : 1;
          if (a.check.exact !== b.check.exact) return a.check.exact ? -1 : 1;
          if (a.check.matched !== b.check.matched) return a.check.matched ? -1 : 1;
          return 0;
        });

      for (const { d, check } of scored.slice(0, 6)) {
        const road = String(d.logradouro || '').trim();
        const neighborhood = String(d.bairro || '').trim();
        const city = String(d.localidade || targetViaCepCity).trim();
        const cep = String(d.cep || '').trim();
        if (!road || !neighborhood) continue;
        const streetWithNum = numberPart ? `${road}, ${numberPart}` : road;
        const cent = getNeighborhoodCentroidFallback(neighborhood, city);
        mapped.push({
          id: `viacep-${cep}-${numberPart || '0'}`,
          street: streetWithNum,
          number: numberPart,
          neighborhood,
          city,
          cep,
          lat: cent?.lat ?? CURITIBA_CENTER_LAT,
          lng: cent?.lng ?? CURITIBA_CENTER_LNG,
          display_label: `${streetWithNum}, ${neighborhood}, ${city}${cep ? ` — CEP ${cep}` : ''}`,
          detection_source: check.exact ? 'viacep' : viaNeighborhoods.length > 1 ? 'center_tiebreak' : 'viacep',
          coord_precision: 'approximate',
          is_ambiguous: !filterNeighborhood && viaNeighborhoods.length > 1 && !check.exact,
          ambiguous_neighborhoods: viaNeighborhoods.length > 1 ? viaNeighborhoods : undefined,
        });
      }
      return mapped;
    } catch {
      return [];
    }
  })();

  // 4. ArcGIS World Geocoder (precisão de número de porta/rooftop em Curitiba e RMC, ~200ms)
  const streetForSearch = exactViaCep?.logradouro || textPart;
  const streetBase = numberPart ? `${streetForSearch}, ${numberPart}` : streetForSearch;
  const arcGisPromise = (async () => {
    const primaryQuery = [
      streetBase || q,
      effectiveNeighborhood || '',
      effectiveCity || 'Curitiba',
      formattedCep,
      'PR, Brasil',
    ]
      .filter(Boolean)
      .join(', ');

    const primaryCands = await queryArcGis(primaryQuery, 2800);
    const validPrimary = primaryCands.filter(
      (c) =>
        (c.precision === 'exact' || c.precision === 'street') &&
        c.score >= 76 &&
        arcGisMatchesNeighborhoodAndCity(c, effectiveNeighborhood, effectiveCity)
    );

    if (validPrimary.length > 0 || !effectiveNeighborhood) {
      return validPrimary.sort(
        (a, b) =>
          scoreArcGisCandidate(b, streetKey, numberPart, effectiveNeighborhood, effectiveCity, cepDigits) -
          scoreArcGisCandidate(a, streetKey, numberPart, effectiveNeighborhood, effectiveCity, cepDigits)
      );
    }

    // Retry without neighborhood string (handles local neighborhood nicknames) while verifying proximity
    const fallbackQuery = [
      streetBase || q,
      effectiveCity || 'Curitiba',
      formattedCep,
      'PR, Brasil',
    ]
      .filter(Boolean)
      .join(', ');
    const fallbackCands = await queryArcGis(fallbackQuery, 2600);
    return fallbackCands
      .filter(
        (c) =>
          (c.precision === 'exact' || c.precision === 'street') &&
          c.score >= 78 &&
          arcGisMatchesNeighborhoodAndCity(c, effectiveNeighborhood, effectiveCity)
      )
      .sort(
        (a, b) =>
          scoreArcGisCandidate(b, streetKey, numberPart, effectiveNeighborhood, effectiveCity, cepDigits) -
          scoreArcGisCandidate(a, streetKey, numberPart, effectiveNeighborhood, effectiveCity, cepDigits)
      );
  })();

  // 5. OpenStreetMap Nominatim (1 única consulta limpa para evitar HTTP 429)
  const mapOsmItem = (
    item: any,
    osmNeighborhoods: string[]
  ): GeocodeSuggestion & { hasExactHouseNumber: boolean; isStreetLevel: boolean; osmRank: number } => {
    const addr = item.address || {};
    const road = addr.road || addr.pedestrian || addr.residential || addr.suburb || textPart;
    const rawHouseNum = String(addr.house_number || '').trim();
    const houseNum = rawHouseNum || numberPart || '';
    const city = addr.city || addr.town || addr.municipality || addr.village || effectiveCity || 'Curitiba';
    const neighborhood =
      addr.suburb ||
      addr.neighbourhood ||
      addr.quarter ||
      addr.city_district ||
      addr.district ||
      effectiveNeighborhood ||
      (normalizeText(city) === 'curitiba' ? 'Centro' : '');
    const cep = String(addr.postcode || formattedCep || '').trim();
    const streetWithNum = houseNum && !road.includes(houseNum) ? `${road}, ${houseNum}` : road;
    const lat = Number(parseFloat(item.lat).toFixed(6));
    const lng = Number(parseFloat(item.lon).toFixed(6));
    const distCenterKm = Number(haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG).toFixed(2));
    const hasMultiple = osmNeighborhoods.length > 1;
    const hasExactHouseNumber = Boolean(rawHouseNum && (!numberPart || rawHouseNum.toLowerCase() === numberPart.toLowerCase()));
    const isStreetLevel = isNominatimStreetLevelResult(item);
    const osmCepDigits = extractCepDigits(addr.postcode);

    let osmRank = 0;
    if (hasExactHouseNumber) osmRank += 100;
    else if (rawHouseNum) osmRank += 35;
    if (isStreetLevel) osmRank += 45;
    else osmRank -= 120;
    if (cepDigits && osmCepDigits && osmCepDigits === cepDigits) osmRank += 70;
    if (effectiveNeighborhood) {
      if (neighborhoodsEquivalent(neighborhood, effectiveNeighborhood)) {
        osmRank += 75;
      } else if (neighborhood) {
        osmRank -= 65;
      }
    }
    if (effectiveCity) {
      if (normalizeText(city) === normalizeText(effectiveCity)) {
        osmRank += 30;
      } else {
        osmRank -= 55;
      }
    }
    if (streetKey && normalizeStreetKey(road) === streetKey) osmRank += 40;
    return {
      id: `osm-${item.place_id}`,
      street: streetWithNum,
      number: houseNum,
      neighborhood,
      city,
      cep,
      lat,
      lng,
      display_label: `${streetWithNum}${neighborhood ? `, ${neighborhood}` : ''}, ${city}${cep ? ` — CEP ${cep}` : ''}`,
      detection_source: rawHouseNum ? 'osm' : hasMultiple ? 'center_tiebreak' : 'osm',
      coord_precision: hasExactHouseNumber ? 'exact' : isStreetLevel ? 'street' : 'approximate',
      is_ambiguous: !filterNeighborhood && hasMultiple && !rawHouseNum,
      ambiguous_neighborhoods: hasMultiple ? osmNeighborhoods : undefined,
      distance_to_center_km: distCenterKm,
      hasExactHouseNumber,
      isStreetLevel,
      osmRank,
    };
  };

  const nominatimPromise = (async () => {
    const freeParts = [
      streetBase || q,
      effectiveNeighborhood || '',
      effectiveCity || 'Curitiba',
      formattedCep,
      'Paraná, Brasil',
    ].filter(Boolean);
    const fp = new URLSearchParams({
      q: freeParts.join(', '),
      format: 'jsonv2',
      addressdetails: '1',
      countrycodes: 'br',
      viewbox: CURITIBA_VIEWBOX,
      bounded: '1',
      limit: '8',
    });
    const batch = await queryNominatim(fp, 2600);
    const rawItems = batch.filter((item) => {
      const lat = parseFloat(item?.lat);
      const lng = parseFloat(item?.lon);
      return Number.isFinite(lat) && Number.isFinite(lng) && haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG) <= 65;
    });
    const osmNeighborhoods = Array.from(
      new Set(
        rawItems
          .map((item) => {
            const addr = item.address || {};
            return String(addr.suburb || addr.neighbourhood || addr.quarter || '').trim();
          })
          .filter(Boolean)
      )
    );

    const mapped = rawItems
      .map((item) => mapOsmItem(item, osmNeighborhoods))
      .filter((item) => item.isStreetLevel);

    mapped.sort((a, b) => {
      if (a.osmRank !== b.osmRank) return b.osmRank - a.osmRank;
      return (a.distance_to_center_km ?? 999) - (b.distance_to_center_km ?? 999);
    });
    return mapped;
  })();

  const [viaCepResults, arcGisResults, osmResults] = await Promise.all([
    viaCepPromise,
    arcGisPromise,
    nominatimPromise,
  ]);

  // Helper to find the best verified rooftop/street coordinate (ArcGIS exact -> OSM exact -> ArcGIS street -> OSM street)
  const findBestExactCoord = (entry: GeocodeSuggestion): {
    lat: number;
    lng: number;
    cep?: string;
    distance_to_center_km: number;
    precision: 'exact' | 'street';
  } | undefined => {
    const entrySk = normalizeStreetKey(entry.street);
    const entryN = normalizeNeighborhoodAlias(entry.neighborhood);
    const entryC = normalizeText(entry.city);
    const entryCep = extractCepDigits(entry.cep);

    const sameOrUnsetNeighborhood = (oNeighborhood?: string) => {
      if (!entryN) return true;
      const oN = normalizeNeighborhoodAlias(oNeighborhood || '');
      if (!oN) return true;
      return neighborhoodsEquivalent(oN, entryN);
    };

    // 1. ArcGIS exact / street match
    const arcMatch =
      arcGisResults.find(
        (a) =>
          a.precision === 'exact' &&
          arcGisMatchesNeighborhoodAndCity(a, entry.neighborhood, entry.city) &&
          (!entrySk ||
            normalizeStreetKey(a.stAddr || a.matchAddr) === entrySk ||
            normalizeStreetKey(a.stAddr || a.matchAddr).includes(entrySk) ||
            entrySk.includes(normalizeStreetKey(a.stAddr || a.matchAddr)))
      ) ||
      arcGisResults.find(
        (a) =>
          a.precision === 'street' &&
          arcGisMatchesNeighborhoodAndCity(a, entry.neighborhood, entry.city) &&
          (!entrySk ||
            normalizeStreetKey(a.stAddr || a.matchAddr) === entrySk ||
            normalizeStreetKey(a.stAddr || a.matchAddr).includes(entrySk))
      );

    if (arcMatch && !isApproximateOrFakeCoord(arcMatch.lat, arcMatch.lng, entry.neighborhood, true)) {
      return {
        lat: arcMatch.lat,
        lng: arcMatch.lng,
        cep: arcMatch.cep || undefined,
        distance_to_center_km: arcMatch.distCenterKm,
        precision: arcMatch.precision === 'exact' ? 'exact' : 'street',
      };
    }

    // 2. OSM exact / street match
    const osmMatch =
      osmResults.find(
        (o) =>
          o.hasExactHouseNumber &&
          normalizeStreetKey(o.street) === entrySk &&
          normalizeText(o.city) === entryC &&
          sameOrUnsetNeighborhood(o.neighborhood)
      ) ||
      (entryCep
        ? osmResults.find(
            (o) =>
              o.isStreetLevel &&
              extractCepDigits(o.cep) === entryCep &&
              normalizeStreetKey(o.street) === entrySk &&
              sameOrUnsetNeighborhood(o.neighborhood)
          )
        : undefined) ||
      osmResults.find(
        (o) =>
          o.isStreetLevel &&
          normalizeStreetKey(o.street) === entrySk &&
          neighborhoodsEquivalent(o.neighborhood, entry.neighborhood) &&
          normalizeText(o.city) === entryC
      ) ||
      (!entryN
        ? osmResults.find(
            (o) => o.isStreetLevel && normalizeStreetKey(o.street) === entrySk && normalizeText(o.city) === entryC
          )
        : undefined);

    if (osmMatch && !isApproximateOrFakeCoord(osmMatch.lat, osmMatch.lng, entry.neighborhood, true)) {
      return {
        lat: osmMatch.lat,
        lng: osmMatch.lng,
        cep: osmMatch.cep || undefined,
        distance_to_center_km: osmMatch.distance_to_center_km ?? Number(haversineKm(osmMatch.lat, osmMatch.lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG).toFixed(2)),
        precision: osmMatch.hasExactHouseNumber ? 'exact' : 'street',
      };
    }

    return undefined;
  };

  // Enrich catalog suggestions with EXACT rooftop/street coordinates (ArcGIS / OSM)
  for (const cat of catalogSuggestions) {
    const best = findBestExactCoord(cat);
    if (best) {
      cat.lat = best.lat;
      cat.lng = best.lng;
      cat.distance_to_center_km = best.distance_to_center_km;
      cat.coord_precision = best.precision;
      if (!cat.cep && best.cep) cat.cep = best.cep;
    }
    const key = `${normalizeStreetKey(cat.street)}|${normalizeNeighborhoodAlias(cat.neighborhood)}|${normalizeText(cat.city)}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push(cat);
    }
  }

  // Enrich ViaCEP suggestions with EXACT coordinates (ArcGIS targeted lookup if needed!)
  for (let i = 0; i < viaCepResults.length; i++) {
    const vc = viaCepResults[i];
    let best = findBestExactCoord(vc);

    if (!best && i < 3) {
      const roadOnly = parseStreetAndNumber(vc.street).textPart || vc.street;
      const targetedQuery = [
        numberPart ? `${roadOnly}, ${numberPart}` : roadOnly,
        vc.neighborhood,
        vc.city || 'Curitiba',
        vc.cep,
        'PR, Brasil',
      ]
        .filter(Boolean)
        .join(', ');
      const targetedArc = await queryArcGis(targetedQuery, 2400);
      const validTargeted = targetedArc.find(
        (a) =>
          (a.precision === 'exact' || a.precision === 'street') &&
          a.score >= 76 &&
          arcGisMatchesNeighborhoodAndCity(a, vc.neighborhood, vc.city) &&
          !isApproximateOrFakeCoord(a.lat, a.lng, vc.neighborhood, true)
      );
      if (validTargeted) {
        best = {
          lat: validTargeted.lat,
          lng: validTargeted.lng,
          cep: validTargeted.cep || undefined,
          distance_to_center_km: validTargeted.distCenterKm,
          precision: validTargeted.precision === 'exact' ? 'exact' : 'street',
        };
      }
    }

    if (best) {
      vc.lat = best.lat;
      vc.lng = best.lng;
      vc.distance_to_center_km = best.distance_to_center_km;
      vc.coord_precision = best.precision;
    }

    const key = `${normalizeStreetKey(vc.street)}|${normalizeNeighborhoodAlias(vc.neighborhood)}|${normalizeText(vc.city)}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push(vc);
    }
  }

  // Add top ArcGIS rooftop/street matches directly so any street in Curitiba/RMC is found accurately
  for (const arc of arcGisResults) {
    const arcRoad = arc.stAddr || streetBase || q;
    const arcNb = arc.neighborhood || effectiveNeighborhood || '';
    const arcCity = arc.city || effectiveCity || 'Curitiba';
    if (filterNeighborhood && arcNb && !neighborhoodsEquivalent(arcNb, filterNeighborhood)) {
      continue;
    }
    const arcParsed = parseStreetAndNumber(arcRoad);
    const effectiveNum = arcParsed.numberPart || numberPart;
    const streetDisplay =
      effectiveNum && !arcRoad.includes(effectiveNum) ? `${arcRoad}, ${effectiveNum}` : arcRoad;
    const key = `${normalizeStreetKey(streetDisplay)}|${normalizeNeighborhoodAlias(arcNb || effectiveNeighborhood)}|${normalizeText(arcCity)}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push({
        id: `arcgis-${arc.lat}-${arc.lng}`,
        street: streetDisplay,
        number: effectiveNum,
        neighborhood: arcNb || effectiveNeighborhood || '',
        city: arcCity,
        cep: arc.cep || formattedCep || '',
        lat: arc.lat,
        lng: arc.lng,
        display_label: `${streetDisplay}${arcNb ? `, ${arcNb}` : ''}, ${arcCity}${arc.cep ? ` — CEP ${arc.cep}` : ''}`,
        detection_source: 'arcgis',
        coord_precision: arc.precision === 'exact' ? 'exact' : 'street',
        is_ambiguous: false,
        distance_to_center_km: arc.distCenterKm,
      });
    }
  }

  for (const osm of osmResults) {
    if (filterNeighborhood && !neighborhoodsEquivalent(osm.neighborhood, filterNeighborhood)) {
      continue;
    }
    const key = `${normalizeStreetKey(osm.street)}|${normalizeNeighborhoodAlias(osm.neighborhood)}|${normalizeText(osm.city)}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      const { hasExactHouseNumber: _h, isStreetLevel: _s, osmRank: _r, ...cleanOsm } = osm;
      results.push(cleanOsm);
    }
  }

  // If user searched a neighborhood/zone or RMC city name (e.g. "Boa Vista", "Zona Boa Vista", "Piraquara")
  // with no street hits, expose the official neighborhood or RMC city entry so table lookup identifies it accurately.
  if (results.length === 0) {
    const cleanedZoneTerm = normalizeNeighborhoodAlias(
      q.replace(/^(?:zona|bairro|regiao)\s+/i, '').trim()
    );
    const cent = CURITIBA_NEIGHBORHOOD_CENTROIDS[cleanedZoneTerm];
    const rmcCent = cleanedZoneTerm !== 'curitiba' ? RMC_CITY_CENTROIDS[cleanedZoneTerm] : undefined;
    if (cent) {
      results.push({
        id: `nb-${cleanedZoneTerm}`,
        street: cent.official,
        number: '',
        neighborhood: cent.official,
        city: 'Curitiba',
        cep: '',
        lat: cent.lat,
        lng: cent.lng,
        display_label: `${cent.official}, Curitiba`,
        detection_source: 'catalog',
        coord_precision: 'approximate',
        is_ambiguous: false,
        distance_to_center_km: Number(
          haversineKm(cent.lat, cent.lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG).toFixed(2)
        ),
      });
    } else if (rmcCent) {
      const cityDisplay = rmcCent.official || q.trim();
      results.push({
        id: `city-${cleanedZoneTerm}`,
        street: cityDisplay,
        number: '',
        neighborhood: '',
        city: cityDisplay,
        cep: '',
        lat: rmcCent.lat,
        lng: rmcCent.lng,
        display_label: `${cityDisplay}, PR`,
        detection_source: 'catalog',
        coord_precision: 'approximate',
        is_ambiguous: false,
        distance_to_center_km: Number(
          haversineKm(rmcCent.lat, rmcCent.lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG).toFixed(2)
        ),
      });
    }
  }

  // Sort exact/street suggestions before approximate centroid suggestions (keeping saved overrides first)
  results.sort((a, b) => {
    const aOv = a.detection_source === 'saved_override' ? 1 : 0;
    const bOv = b.detection_source === 'saved_override' ? 1 : 0;
    if (aOv !== bOv) return bOv - aOv;
    const precScore = (p?: string) => (p === 'exact' ? 3 : p === 'street' ? 2 : 1);
    const diff = precScore(b.coord_precision) - precScore(a.coord_precision);
    if (diff !== 0) return diff;
    return 0;
  });

  return results.slice(0, 10);
}

const routeDistanceCache = new Map<string, number>();

export async function resolveAddressCoordinates(params: {
  address?: string;
  neighborhood?: string;
  city?: string;
  cep?: string;
  allowNeighborhoodFallback?: boolean;
}): Promise<{
  lat: number | null;
  lng: number | null;
  neighborhood: string;
  city: string;
  resolved: boolean;
  precision: 'exact' | 'street' | 'neighborhood' | 'none';
}> {
  const cleanAddress = expandCuritibaAliases(String(params.address || '').trim());
  const cleanNeighborhood = expandCuritibaAliases(String(params.neighborhood || '').trim());
  const cleanCity = String(params.city || 'Curitiba').trim() || 'Curitiba';
  const cleanCep = String(params.cep || '').trim();
  const hasStreet = isAddressTextSpecific(cleanAddress);
  const cepDigits = extractCepDigits(cleanCep);
  const formattedCep = cepDigits ? formatCep(cepDigits) : '';

  const parsedStreet = parseStreetAndNumber(cleanAddress);
  const streetText = parsedStreet.textPart || cleanAddress;
  const numberPart = parsedStreet.numberPart;
  const streetKey = normalizeStreetKey(streetText);
  const targetN = normalizeNeighborhoodAlias(cleanNeighborhood);
  const targetC = normalizeText(cleanCity);

  // 1. Check manually-verified DB override for this exact street + house number first
  if (hasStreet && streetKey.length >= 3) {
    try {
      const overrideRows = await db
        .select()
        .from(addressNeighborhoodOverrides)
        .where(eq(addressNeighborhoodOverrides.street_key, streetKey))
        .orderBy(desc(addressNeighborhoodOverrides.id))
        .limit(8);

      const exactOverride = overrideRows.find((ov) => {
        if (ov.lat == null || ov.lng == null) return false;
        if (isApproximateOrFakeCoord(ov.lat, ov.lng, ov.neighborhood, true)) return false;
        if (targetC && normalizeText(ov.city) !== targetC) return false;
        if (targetN && !neighborhoodsEquivalent(ov.neighborhood, cleanNeighborhood)) return false;
        if (numberPart) return ov.street_number === numberPart;
        return ov.street_number === '';
      });

      if (exactOverride && exactOverride.lat != null && exactOverride.lng != null) {
        return {
          lat: exactOverride.lat,
          lng: exactOverride.lng,
          neighborhood: cleanNeighborhood || exactOverride.neighborhood,
          city: cleanCity || exactOverride.city,
          resolved: true,
          precision: 'exact',
        };
      }
    } catch {
      // Non-fatal
    }
  }

  // 2. ArcGIS World Geocoder — rooftop / exact house-number precision
  if (hasStreet || cepDigits.length === 8) {
    let resolvedStreetForGeo = cleanAddress;
    let resolvedNbForGeo = cleanNeighborhood;
    let resolvedCityForGeo = cleanCity;

    if (cepDigits.length === 8 && (!hasStreet || !resolvedNbForGeo)) {
      const vc = await fetchViaCepByCode(cepDigits);
      if (vc) {
        if (!hasStreet && vc.logradouro) resolvedStreetForGeo = vc.logradouro;
        if (!resolvedNbForGeo && vc.bairro) resolvedNbForGeo = vc.bairro;
        if (vc.localidade) resolvedCityForGeo = vc.localidade;
      }
    }

    const primaryLine = [
      resolvedStreetForGeo,
      resolvedNbForGeo,
      resolvedCityForGeo,
      formattedCep,
      'PR, Brasil',
    ]
      .filter(Boolean)
      .join(', ');

    let arcCands = await queryArcGis(primaryLine, 3200);
    let validArc = arcCands
      .filter(
        (c) =>
          (c.precision === 'exact' || c.precision === 'street') &&
          c.score >= 78 &&
          arcGisMatchesNeighborhoodAndCity(c, resolvedNbForGeo, resolvedCityForGeo) &&
          !isApproximateOrFakeCoord(c.lat, c.lng, resolvedNbForGeo, true)
      )
      .sort(
        (a, b) =>
          scoreArcGisCandidate(b, streetKey, numberPart, resolvedNbForGeo, resolvedCityForGeo, cepDigits) -
          scoreArcGisCandidate(a, streetKey, numberPart, resolvedNbForGeo, resolvedCityForGeo, cepDigits)
      );

    // Retry without neighborhood string (handles informal neighborhood names) while validating proximity/city
    if (validArc.length === 0 && resolvedNbForGeo) {
      const secondaryLine = [
        resolvedStreetForGeo,
        resolvedCityForGeo,
        formattedCep,
        'PR, Brasil',
      ]
        .filter(Boolean)
        .join(', ');
      arcCands = await queryArcGis(secondaryLine, 3000);
      validArc = arcCands
        .filter(
          (c) =>
            (c.precision === 'exact' || c.precision === 'street') &&
            c.score >= 80 &&
            arcGisMatchesNeighborhoodAndCity(c, resolvedNbForGeo, resolvedCityForGeo) &&
            !isApproximateOrFakeCoord(c.lat, c.lng, resolvedNbForGeo, true)
        )
        .sort(
          (a, b) =>
            scoreArcGisCandidate(b, streetKey, numberPart, resolvedNbForGeo, resolvedCityForGeo, cepDigits) -
            scoreArcGisCandidate(a, streetKey, numberPart, resolvedNbForGeo, resolvedCityForGeo, cepDigits)
        );
    }

    if (validArc.length > 0) {
      const best = validArc[0];
      return {
        lat: best.lat,
        lng: best.lng,
        neighborhood: resolvedNbForGeo || best.neighborhood,
        city: resolvedCityForGeo || best.city,
        resolved: true,
        precision: best.precision === 'exact' ? 'exact' : 'street',
      };
    }

    // 3. Fallback to OpenStreetMap Nominatim (strictly street/house level, never city/neighborhood blob)
    try {
      const freeParts = [
        resolvedStreetForGeo,
        resolvedNbForGeo,
        resolvedCityForGeo,
        formattedCep,
        'Paraná, Brasil',
      ].filter(Boolean);
      const fp = new URLSearchParams({
        q: freeParts.join(', '),
        format: 'jsonv2',
        addressdetails: '1',
        countrycodes: 'br',
        viewbox: CURITIBA_VIEWBOX,
        bounded: '1',
        limit: '6',
      });
      const osmData = await queryNominatim(fp, 2800);
      const validOsm = osmData
        .filter((item) => {
          if (!isNominatimStreetLevelResult(item)) return false;
          const lat = parseFloat(item?.lat);
          const lng = parseFloat(item?.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
          if (haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG) > 65) return false;
          const addr = item.address || {};
          const itemCity = addr.city || addr.town || addr.municipality || addr.village || '';
          if (targetC && itemCity && normalizeText(itemCity) !== targetC) return false;
          const itemNb = addr.suburb || addr.neighbourhood || addr.quarter || '';
          if (targetN && itemNb && !neighborhoodsEquivalent(itemNb, resolvedNbForGeo)) return false;
          if (isApproximateOrFakeCoord(lat, lng, resolvedNbForGeo, true)) return false;
          return true;
        })
        .sort((a, b) => {
          const aNum = a?.address?.house_number ? 1 : 0;
          const bNum = b?.address?.house_number ? 1 : 0;
          return bNum - aNum;
        });

      if (validOsm.length > 0) {
        const best = validOsm[0];
        const addr = best.address || {};
        const lat = Number(parseFloat(best.lat).toFixed(6));
        const lng = Number(parseFloat(best.lon).toFixed(6));
        const hasNum = Boolean(addr.house_number);
        return {
          lat,
          lng,
          neighborhood: resolvedNbForGeo || addr.suburb || addr.neighbourhood || '',
          city: resolvedCityForGeo || addr.city || addr.town || cleanCity,
          resolved: true,
          precision: hasNum ? 'exact' : 'street',
        };
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 4. Neighborhood centroid fallback is ONLY allowed when explicitly requested (e.g., distance pricing estimation)
  // OR when the caller provided ONLY a neighborhood with NO street address at all.
  if ((!hasStreet || params.allowNeighborhoodFallback) && cleanNeighborhood.length >= 2) {
    const cent = getNeighborhoodCentroidFallback(cleanNeighborhood, cleanCity);
    if (cent) {
      return {
        lat: cent.lat,
        lng: cent.lng,
        neighborhood: cleanNeighborhood,
        city: cleanCity,
        resolved: true,
        precision: 'neighborhood',
      };
    }
  }

  // NEVER return fake hardcoded Centro (-25.4372, -49.27) or Batel (-25.4422, -49.2845)!
  return {
    lat: null,
    lng: null,
    neighborhood: cleanNeighborhood,
    city: cleanCity,
    resolved: false,
    precision: 'none',
  };
}

export async function computeDirectRouteDistanceKm(
  latA: number,
  lngA: number,
  latB: number,
  lngB: number
): Promise<{ distanceKm: number; source: 'osrm' | 'haversine' | 'same_point' }> {
  if (
    !Number.isFinite(latA) ||
    !Number.isFinite(lngA) ||
    !Number.isFinite(latB) ||
    !Number.isFinite(lngB)
  ) {
    return { distanceKm: 0, source: 'same_point' };
  }

  if (Math.abs(latA - latB) < 0.00001 && Math.abs(lngA - lngB) < 0.00001) {
    return { distanceKm: 0, source: 'same_point' };
  }

  const cacheKey = `${latA.toFixed(5)},${lngA.toFixed(5)}->${latB.toFixed(5)},${lngB.toFixed(5)}`;
  const cached = routeDistanceCache.get(cacheKey);
  if (cached !== undefined) {
    return { distanceKm: cached, source: 'osrm' };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const url = `https://router.project-osrm.org/route/v1/driving/${lngA},${latA};${lngB},${latB}?overview=false`;
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (resp.ok) {
      const data = (await resp.json()) as any;
      const meters = data?.routes?.[0]?.distance;
      if (data?.code === 'Ok' && typeof meters === 'number' && Number.isFinite(meters) && meters > 0) {
        const km = Number((meters / 1000).toFixed(2));
        if (routeDistanceCache.size >= 500) {
          const oldestKey = routeDistanceCache.keys().next().value;
          if (oldestKey) routeDistanceCache.delete(oldestKey);
        }
        routeDistanceCache.set(cacheKey, km);
        return { distanceKm: km, source: 'osrm' };
      }
    }
  } catch {
    // Fallback to Haversine below if OSRM is unavailable
  }

  const straightKm = Number(haversineKm(latA, lngA, latB, lngB).toFixed(2));
  return { distanceKm: straightKm, source: 'haversine' };
}

export interface OptimizableRouteStop {
  stopKey: string;
  requiresStopKey?: string | null;
  orderId: number;
  orderCode: string;
  type: 'pickup' | 'delivery';
  address: string;
  neighborhood: string;
  city: string;
  lat: number;
  lng: number;
  coordsVerified?: boolean;
  isFull: boolean;
  clientName: string;
  isReturn?: boolean;
}

export interface OptimizedMultiStopResult {
  stops: Array<
    OptimizableRouteStop & {
      legDurationSec: number;
      legDistanceKm: number;
      cumulativeDurationSec: number;
    }
  >;
  totalKm: number;
  totalDurationSec: number;
  source: 'osrm' | 'haversine';
  polyline?: [number, number][];
}

const routeMatrixCache = new Map<
  string,
  { durations: number[][]; distances: number[][]; source: 'osrm' | 'haversine'; savedAt: number }
>();

const URBAN_MOTO_SPEED_MPS = (28 * 1000) / 3600; // ~28 km/h realistic urban courier average
const ROAD_TORTUOSITY_FACTOR = 1.32;

function fallbackLegMetrics(latA: number, lngA: number, latB: number, lngB: number): {
  durationSec: number;
  distanceMeters: number;
} {
  const straightMeters = haversineKm(latA, lngA, latB, lngB) * 1000;
  if (!Number.isFinite(straightMeters) || straightMeters < 15) {
    return { durationSec: 0, distanceMeters: 0 };
  }
  const roadMeters = straightMeters * ROAD_TORTUOSITY_FACTOR;
  return {
    durationSec: roadMeters / URBAN_MOTO_SPEED_MPS,
    distanceMeters: roadMeters,
  };
}

async function fetchOsrmTimeDistanceMatrix(
  coords: Array<{ lat: number; lng: number }>
): Promise<{ durations: number[][]; distances: number[][]; source: 'osrm' | 'haversine' }> {
  const n = coords.length;
  const cacheKey = coords.map((c) => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`).join(';');
  const cached = routeMatrixCache.get(cacheKey);
  if (cached && Date.now() - cached.savedAt < 90_000) {
    return { durations: cached.durations, distances: cached.distances, source: cached.source };
  }

  let durations: number[][] | null = null;
  let distances: number[][] | null = null;
  let source: 'osrm' | 'haversine' = 'haversine';

  try {
    const coordParam = coords.map((c) => `${c.lng.toFixed(6)},${c.lat.toFixed(6)}`).join(';');
    const url = `https://router.project-osrm.org/table/v1/driving/${coordParam}?annotations=duration,distance`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3800);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (resp.ok) {
      const data = (await resp.json()) as any;
      if (
        data?.code === 'Ok' &&
        Array.isArray(data.durations) &&
        data.durations.length === n &&
        Array.isArray(data.distances) &&
        data.distances.length === n
      ) {
        durations = Array.from({ length: n }, (_, i) =>
          Array.from({ length: n }, (_, j) => {
            if (i === j) return 0;
            const raw = data.durations[i]?.[j];
            if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
            return fallbackLegMetrics(coords[i].lat, coords[i].lng, coords[j].lat, coords[j].lng)
              .durationSec;
          })
        );
        distances = Array.from({ length: n }, (_, i) =>
          Array.from({ length: n }, (_, j) => {
            if (i === j) return 0;
            const raw = data.distances[i]?.[j];
            if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
            return fallbackLegMetrics(coords[i].lat, coords[i].lng, coords[j].lat, coords[j].lng)
              .distanceMeters;
          })
        );
        source = 'osrm';
      }
    }
  } catch {
    // Fallback to road-adjusted Haversine matrix below
  }

  if (!durations || !distances) {
    durations = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) =>
        i === j
          ? 0
          : fallbackLegMetrics(coords[i].lat, coords[i].lng, coords[j].lat, coords[j].lng).durationSec
      )
    );
    distances = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) =>
        i === j
          ? 0
          : fallbackLegMetrics(coords[i].lat, coords[i].lng, coords[j].lat, coords[j].lng)
              .distanceMeters
      )
    );
    source = 'haversine';
  }

  if (routeMatrixCache.size >= 120) {
    const oldest = routeMatrixCache.keys().next().value;
    if (oldest) routeMatrixCache.delete(oldest);
  }
  routeMatrixCache.set(cacheKey, { durations, distances, source, savedAt: Date.now() });
  return { durations, distances, source };
}

async function fetchOsrmRoutePolyline(
  orderedCoords: Array<{ lat: number; lng: number }>
): Promise<[number, number][] | undefined> {
  if (orderedCoords.length < 2) return undefined;
  try {
    const coordParam = orderedCoords
      .map((c) => `${c.lng.toFixed(6)},${c.lat.toFixed(6)}`)
      .join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordParam}?overview=simplified&geometries=geojson`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2800);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!resp.ok) return undefined;
    const data = (await resp.json()) as any;
    const rawCoords = data?.routes?.[0]?.geometry?.coordinates;
    if (data?.code === 'Ok' && Array.isArray(rawCoords) && rawCoords.length >= 2) {
      return rawCoords
        .filter(
          (pt: any) =>
            Array.isArray(pt) &&
            pt.length >= 2 &&
            typeof pt[0] === 'number' &&
            typeof pt[1] === 'number'
        )
        .map((pt: [number, number]): [number, number] => [pt[1], pt[0]]);
    }
  } catch {
    // Non-fatal: map renders straight polyline fallback
  }
  return undefined;
}

/**
 * Exact minimum-travel-time Precedence-Constrained Pickup & Delivery route optimizer.
 * Node 0 = courier current position; nodes 1..K = pending stops.
 * Uses Held-Karp bitmask DP over precedence-valid states for K <= 14 (100% optimal),
 * and greedy fastest-next + precedence-preserving 2-opt for larger batches.
 */
export async function optimizeMultiStopRoute(params: {
  startLat: number;
  startLng: number;
  stops: OptimizableRouteStop[];
}): Promise<OptimizedMultiStopResult> {
  const { startLat, startLng, stops } = params;
  const k = stops.length;
  if (k === 0) {
    return { stops: [], totalKm: 0, totalDurationSec: 0, source: 'haversine' };
  }

  const coords = [{ lat: startLat, lng: startLng }, ...stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const { durations, distances, source } = await fetchOsrmTimeDistanceMatrix(coords);

  const keyToIdx = new Map<string, number>();
  stops.forEach((s, i) => keyToIdx.set(s.stopKey, i));

  // prereq[i] = index of required preceding stop (0..k-1) or -1 if none
  const prereq = stops.map((s) => {
    if (!s.requiresStopKey) return -1;
    const idx = keyToIdx.get(s.requiresStopKey);
    return idx !== undefined ? idx : -1;
  });

  // Cost function: primarily minimize road driving duration (seconds), tie-break gently by distance
  const edgeCost = (fromNode: number, toNode: number): number => {
    return durations[fromNode][toNode] + distances[fromNode][toNode] * 0.0005;
  };

  let bestOrderIdx: number[] = [];

  if (k <= 14) {
    // Exact Held-Karp DP over reachable precedence-valid subsets
    const dp = new Map<number, Float64Array>();
    const parent = new Map<number, Int8Array>();
    const layers: number[][] = Array.from({ length: k + 1 }, () => []);

    for (let i = 0; i < k; i++) {
      if (prereq[i] !== -1) continue;
      const mask = 1 << i;
      const costs = new Float64Array(k).fill(Infinity);
      const prevs = new Int8Array(k).fill(-1);
      costs[i] = edgeCost(0, i + 1);
      dp.set(mask, costs);
      parent.set(mask, prevs);
      layers[1].push(mask);
    }

    for (let step = 1; step < k; step++) {
      const currentLayer = layers[step];
      for (const mask of currentLayer) {
        const costs = dp.get(mask)!;
        for (let next = 0; next < k; next++) {
          if (mask & (1 << next)) continue;
          const req = prereq[next];
          if (req !== -1 && (mask & (1 << req)) === 0) continue;

          const nextMask = mask | (1 << next);
          let nextCosts = dp.get(nextMask);
          let nextPrevs = parent.get(nextMask);
          if (!nextCosts) {
            nextCosts = new Float64Array(k).fill(Infinity);
            nextPrevs = new Int8Array(k).fill(-1);
            dp.set(nextMask, nextCosts);
            parent.set(nextMask, nextPrevs);
            layers[step + 1].push(nextMask);
          }

          for (let last = 0; last < k; last++) {
            const c = costs[last];
            if (!Number.isFinite(c)) continue;
            const cand = c + edgeCost(last + 1, next + 1);
            if (cand < nextCosts[next]) {
              nextCosts[next] = cand;
              nextPrevs![next] = last;
            }
          }
        }
      }
    }

    const fullMask = (1 << k) - 1;
    const finalCosts = dp.get(fullMask);
    if (finalCosts) {
      let bestLast = -1;
      let bestTotal = Infinity;
      for (let last = 0; last < k; last++) {
        if (finalCosts[last] < bestTotal) {
          bestTotal = finalCosts[last];
          bestLast = last;
        }
      }
      if (bestLast >= 0) {
        let curMask = fullMask;
        let curLast = bestLast;
        const rev: number[] = [];
        while (curLast >= 0) {
          rev.push(curLast);
          const prevLast = parent.get(curMask)?.[curLast] ?? -1;
          curMask ^= 1 << curLast;
          curLast = prevLast;
        }
        bestOrderIdx = rev.reverse();
      }
    }
  }

  // Fallback / large batch solver (> 14 stops): fastest-next + precedence-preserving local search
  if (bestOrderIdx.length !== k) {
    const visited = new Set<number>();
    const seq: number[] = [];
    let curNode = 0;

    while (seq.length < k) {
      let bestNext = -1;
      let bestCost = Infinity;
      for (let i = 0; i < k; i++) {
        if (visited.has(i)) continue;
        if (prereq[i] !== -1 && !visited.has(prereq[i])) continue;
        const c = edgeCost(curNode, i + 1);
        if (c < bestCost) {
          bestCost = c;
          bestNext = i;
        }
      }
      if (bestNext < 0) break;
      visited.add(bestNext);
      seq.push(bestNext);
      curNode = bestNext + 1;
    }

    const isValidOrder = (arr: number[]): boolean => {
      const pos = new Map<number, number>();
      arr.forEach((idx, p) => pos.set(idx, p));
      for (let i = 0; i < arr.length; i++) {
        const stopIdx = arr[i];
        const req = prereq[stopIdx];
        if (req !== -1 && (pos.get(req) ?? Infinity) > i) return false;
      }
      return true;
    };

    const seqCost = (arr: number[]): number => {
      let total = 0;
      let prev = 0;
      for (const idx of arr) {
        total += edgeCost(prev, idx + 1);
        prev = idx + 1;
      }
      return total;
    };

    let improved = true;
    let bestCostNow = seqCost(seq);
    let passes = 0;
    while (improved && passes < 25) {
      improved = false;
      passes++;
      for (let i = 0; i < seq.length; i++) {
        for (let j = 0; j < seq.length; j++) {
          if (i === j) continue;
          const trial = [...seq];
          const [moved] = trial.splice(i, 1);
          trial.splice(j, 0, moved);
          if (!isValidOrder(trial)) continue;
          const tc = seqCost(trial);
          if (tc + 1e-6 < bestCostNow) {
            bestCostNow = tc;
            seq.splice(0, seq.length, ...trial);
            improved = true;
          }
        }
      }
    }
    bestOrderIdx = seq;
  }

  let prevNode = 0;
  let totalMeters = 0;
  let totalDurationSec = 0;
  const orderedStops = bestOrderIdx.map((idx) => {
    const legSec = Math.max(0, Math.round(durations[prevNode][idx + 1]));
    const legMeters = Math.max(0, distances[prevNode][idx + 1]);
    totalMeters += legMeters;
    totalDurationSec += legSec;
    prevNode = idx + 1;
    return {
      ...stops[idx],
      legDurationSec: legSec,
      legDistanceKm: Number((legMeters / 1000).toFixed(2)),
      cumulativeDurationSec: totalDurationSec,
    };
  });

  const orderedCoords = [
    { lat: startLat, lng: startLng },
    ...orderedStops.map((s) => ({ lat: s.lat, lng: s.lng })),
  ];
  const polyline = await fetchOsrmRoutePolyline(orderedCoords);

  return {
    stops: orderedStops,
    totalKm: Number((totalMeters / 1000).toFixed(2)),
    totalDurationSec,
    source,
    polyline,
  };
}


