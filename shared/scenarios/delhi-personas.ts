import type { Persona } from '../types';

export interface DelhiPersona extends Persona {
  residesIn: Region;
  worksInDelhi: boolean;
  dailyWage: boolean;
  sector: 'construction' | 'logistics' | 'retail' | 'it_services' | 'government' | 'education' | 'healthcare' | 'manufacturing' | 'street_vending' | 'domestic_work' | 'transport' | 'student' | 'retired' | 'gig_delivery';
  employer: 'private' | 'government' | 'self' | 'informal' | 'none';
  canWorkFromHome: boolean;
  essentialService: boolean;
  vehicle: {
    type: 'none' | 'two_wheeler' | 'car' | 'auto_rickshaw' | 'taxi' | 'lgv_goods' | 'mgv_goods' | 'truck_hgv' | 'bus';
    fuel: 'none' | 'petrol' | 'diesel' | 'cng' | 'lng' | 'electric';
    bsNorm: 'NA' | 'BS3' | 'BS4' | 'BS6';
    ageYears: number;
    registeredIn: 'NA' | 'DL' | 'HR' | 'UP' | 'other';
    commercial: boolean;
    carriesEssentialGoods: boolean;
  };
  commuteMode: 'own_vehicle' | 'metro' | 'bus' | 'auto' | 'walk' | 'cycle' | 'wfh';
  commuteKm: number;
  construction: 'none' | 'private_building' | 'public_linear' | 'hospital_defence';
  usesDieselGenerator: boolean;
  children: { count: number; youngestClass: number | null };
  health: { respiratory: boolean; senior: boolean; disability: boolean };
}

type Region = 'Delhi' | 'Gurugram' | 'Noida' | 'Ghaziabad' | 'Faridabad' | 'Sonipat';

// Deterministic synthetic residents. Every field here is something a compiled rule may read.

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Loc = { name: string; lon: number; lat: number; district: string; region?: Region };
const L: Record<string, Loc> = {
  laxmi: { name: 'Laxmi Nagar', lon: 77.277, lat: 28.632, district: 'East' },
  mayur: { name: 'Mayur Vihar', lon: 77.297, lat: 28.608, district: 'East' },
  shahdara: { name: 'Shahdara', lon: 77.289, lat: 28.673, district: 'North East' },
  seelampur: { name: 'Seelampur', lon: 77.267, lat: 28.669, district: 'North East' },
  chandni: { name: 'Chandni Chowk', lon: 77.23, lat: 28.656, district: 'Central' },
  karol: { name: 'Karol Bagh', lon: 77.19, lat: 28.651, district: 'Central' },
  cp: { name: 'Connaught Place', lon: 77.219, lat: 28.632, district: 'New Delhi' },
  civil: { name: 'Civil Lines', lon: 77.224, lat: 28.681, district: 'North' },
  campus: { name: 'North Campus', lon: 77.209, lat: 28.688, district: 'North' },
  rohini: { name: 'Rohini', lon: 77.116, lat: 28.738, district: 'North West' },
  pitampura: { name: 'Pitampura', lon: 77.131, lat: 28.703, district: 'North West' },
  narela: { name: 'Narela', lon: 77.093, lat: 28.853, district: 'North West' },
  bawana: { name: 'Bawana Industrial Area', lon: 77.034, lat: 28.799, district: 'North West' },
  azadpur: { name: 'Azadpur Mandi', lon: 77.178, lat: 28.707, district: 'North West' },
  wazirpur: { name: 'Wazirpur Industrial Area', lon: 77.165, lat: 28.699, district: 'North West' },
  janakpuri: { name: 'Janakpuri', lon: 77.083, lat: 28.622, district: 'West' },
  dwarka: { name: 'Dwarka', lon: 77.046, lat: 28.592, district: 'South West' },
  najafgarh: { name: 'Najafgarh', lon: 76.98, lat: 28.609, district: 'South West' },
  uttam: { name: 'Uttam Nagar', lon: 77.059, lat: 28.621, district: 'West' },
  punjabi: { name: 'Punjabi Bagh', lon: 77.131, lat: 28.668, district: 'West' },
  mundka: { name: 'Mundka', lon: 77.031, lat: 28.682, district: 'West' },
  rajouri: { name: 'Rajouri Garden', lon: 77.121, lat: 28.642, district: 'West' },
  vasant: { name: 'Vasant Kunj', lon: 77.158, lat: 28.52, district: 'South West' },
  saket: { name: 'Saket', lon: 77.207, lat: 28.524, district: 'South' },
  hauz: { name: 'Hauz Khas', lon: 77.206, lat: 28.549, district: 'South' },
  lajpat: { name: 'Lajpat Nagar', lon: 77.243, lat: 28.568, district: 'South' },
  okhla: { name: 'Okhla Industrial Area', lon: 77.271, lat: 28.531, district: 'South' },
  jamia: { name: 'Jamia Nagar', lon: 77.283, lat: 28.562, district: 'South' },
  nehru: { name: 'Nehru Place', lon: 77.25, lat: 28.549, district: 'South' },
  sangam: { name: 'Sangam Vihar', lon: 77.239, lat: 28.501, district: 'South' },
  mehrauli: { name: 'Mehrauli', lon: 77.178, lat: 28.524, district: 'South' },
  kalkaji: { name: 'Kalkaji', lon: 77.259, lat: 28.54, district: 'South' },
  rkpuram: { name: 'RK Puram', lon: 77.177, lat: 28.567, district: 'South West' },
  lodhi: { name: 'Lodhi Colony', lon: 77.226, lat: 28.586, district: 'New Delhi' },
  ito: { name: 'ITO', lon: 77.241, lat: 28.629, district: 'Central' },
  anand: { name: 'Anand Vihar', lon: 77.315, lat: 28.647, district: 'East' },
  kashmere: { name: 'Kashmere Gate', lon: 77.229, lat: 28.667, district: 'North' },
  paharganj: { name: 'Paharganj', lon: 77.212, lat: 28.645, district: 'Central' },
  mangolpuri: { name: 'Mangolpuri', lon: 77.085, lat: 28.692, district: 'North West' },
  mahipalpur: { name: 'Mahipalpur (IGI)', lon: 77.123, lat: 28.545, district: 'South West' },
  burari: { name: 'Burari', lon: 77.2, lat: 28.755, district: 'North' },
  // NCR residents are pinned at the border crossing they use to enter Delhi.
  kapashera: { name: 'Kapashera Border (from Gurugram)', lon: 77.082, lat: 28.526, district: 'NCR border', region: 'Gurugram' },
  dnd: { name: 'DND / Kalindi Kunj (from Noida)', lon: 77.3, lat: 28.553, district: 'NCR border', region: 'Noida' },
  ghazipur: { name: 'Ghazipur Border (from Ghaziabad)', lon: 77.326, lat: 28.628, district: 'NCR border', region: 'Ghaziabad' },
  singhu: { name: 'Singhu Border (from Sonipat)', lon: 77.118, lat: 28.85, district: 'NCR border', region: 'Sonipat' },
  badarpur: { name: 'Badarpur Border (from Faridabad)', lon: 77.303, lat: 28.493, district: 'NCR border', region: 'Faridabad' },
};

const FIRST_M = ['Ramesh', 'Suresh', 'Imran', 'Harpreet', 'Vikas', 'Manoj', 'Salim', 'Deepak', 'Arjun', 'Naveen', 'Rakesh', 'Sanjay', 'Faizan', 'Gurmeet', 'Anil', 'Pankaj', 'Rohit', 'Karan', 'Mohit', 'Yusuf', 'Ajay', 'Bunty', 'Lokesh', 'Tarun'];
const FIRST_F = ['Sunita', 'Pooja', 'Shabnam', 'Kavita', 'Neha', 'Anjali', 'Rekha', 'Simran', 'Farah', 'Meena', 'Ritu', 'Priya', 'Geeta', 'Nisha', 'Zoya', 'Lakshmi', 'Aarti', 'Divya', 'Seema', 'Tanvi'];
const LAST = ['Sharma', 'Yadav', 'Khan', 'Singh', 'Gupta', 'Verma', 'Ansari', 'Chauhan', 'Arora', 'Mishra', 'Kumar', 'Bhatia', 'Qureshi', 'Tyagi', 'Jha', 'Rawat', 'Malhotra', 'Saini', 'Pal', 'Negi', 'Bansal', 'Dagar'];

type Draft = Omit<DelhiPersona, 'id' | 'name' | 'lon' | 'lat' | 'locality' | 'residesIn' | 'group'> & { female?: boolean };
type Ctx = { r: () => number; pick: <T>(xs: T[]) => T; int: (a: number, b: number) => number; chance: (p: number) => boolean };
type Archetype = { key: string; n: number; locs: (keyof typeof L)[]; make: (c: Ctx) => Draft };

const noVehicle = { type: 'none', fuel: 'none', bsNorm: 'NA', ageYears: 0, registeredIn: 'NA', commercial: false, carriesEssentialGoods: false } as const;
const base = {
  worksInDelhi: true, dailyWage: false, canWorkFromHome: false, essentialService: false, construction: 'none',
  usesDieselGenerator: false, children: { count: 0, youngestClass: null }, health: { respiratory: false, senior: false, disability: false },
} as const;

const A: Archetype[] = [
  { key: 'cng_auto', n: 7, locs: ['laxmi', 'seelampur', 'uttam', 'sangam', 'paharganj', 'jamia', 'mangolpuri'], make: (c) => ({ ...base, archetype: 'CNG auto-rickshaw driver', occupation: 'Auto-rickshaw driver', age: c.int(28, 58), monthlyIncomeINR: c.int(18, 26) * 1000, dailyWage: true, sector: 'transport', employer: 'self', vehicle: { type: 'auto_rickshaw', fuel: 'cng', bsNorm: c.pick(['BS4', 'BS6']), ageYears: c.int(2, 12), registeredIn: 'DL', commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(40, 90), children: { count: c.int(1, 3), youngestClass: c.int(0, 9) } }) },
  { key: 'e_rickshaw', n: 4, locs: ['shahdara', 'chandni', 'burari', 'najafgarh'], make: (c) => ({ ...base, archetype: 'E-rickshaw driver', occupation: 'E-rickshaw driver', age: c.int(22, 50), monthlyIncomeINR: c.int(14, 20) * 1000, dailyWage: true, sector: 'transport', employer: 'self', vehicle: { type: 'auto_rickshaw', fuel: 'electric', bsNorm: 'NA', ageYears: c.int(1, 5), registeredIn: 'DL', commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(25, 50) }) },
  { key: 'diesel_cab', n: 7, locs: ['mahipalpur', 'kapashera', 'dnd', 'ghazipur', 'dwarka', 'badarpur', 'anand'], make: (c) => ({ ...base, archetype: 'App-cab driver (diesel)', occupation: 'App-cab driver', age: c.int(25, 52), monthlyIncomeINR: c.int(24, 36) * 1000, dailyWage: true, sector: 'transport', employer: 'self', vehicle: { type: 'taxi', fuel: 'diesel', bsNorm: c.pick(['BS4', 'BS4', 'BS6']), ageYears: c.int(3, 9), registeredIn: c.pick(['HR', 'UP', 'DL']), commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(120, 220), children: { count: c.int(0, 2), youngestClass: c.int(0, 8) } }) },
  { key: 'cng_cab', n: 5, locs: ['rohini', 'janakpuri', 'lajpat', 'mayur', 'kapashera'], make: (c) => ({ ...base, archetype: 'App-cab driver (CNG)', occupation: 'App-cab driver', age: c.int(24, 50), monthlyIncomeINR: c.int(26, 38) * 1000, dailyWage: true, sector: 'transport', employer: 'self', vehicle: { type: 'taxi', fuel: 'cng', bsNorm: 'BS6', ageYears: c.int(1, 6), registeredIn: c.pick(['DL', 'DL', 'HR']), commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(120, 200) }) },
  { key: 'tempo_material', n: 6, locs: ['mundka', 'narela', 'badarpur', 'najafgarh', 'ghazipur', 'okhla'], make: (c) => ({ ...base, archetype: 'Tempo driver (building material)', occupation: 'Goods tempo driver', age: c.int(24, 55), monthlyIncomeINR: c.int(18, 28) * 1000, dailyWage: true, sector: 'logistics', employer: 'informal', vehicle: { type: 'lgv_goods', fuel: 'diesel', bsNorm: c.pick(['BS3', 'BS4', 'BS4', 'BS6']), ageYears: c.int(4, 14), registeredIn: c.pick(['DL', 'HR', 'UP']), commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(60, 140) }) },
  { key: 'lcv_essentials', n: 8, locs: ['azadpur', 'ghazipur', 'okhla', 'karol', 'najafgarh'], make: (c) => ({ ...base, archetype: 'Essentials delivery (milk / vegetables)', occupation: 'Vegetable & milk supply driver', age: c.int(24, 55), monthlyIncomeINR: c.int(20, 30) * 1000, dailyWage: true, sector: 'logistics', employer: 'informal', vehicle: { type: 'lgv_goods', fuel: c.pick(['diesel', 'diesel', 'diesel', 'cng']), bsNorm: c.pick(['BS4', 'BS4', 'BS6']), ageYears: c.int(3, 11), registeredIn: c.pick(['DL', 'HR', 'UP', 'HR']), commercial: true, carriesEssentialGoods: true }, commuteMode: 'own_vehicle', commuteKm: c.int(60, 150) }) },
  { key: 'truck', n: 9, locs: ['kapashera', 'ghazipur', 'badarpur', 'narela', 'mundka', 'azadpur', 'bawana'], make: (c) => { const ess = c.chance(0.45); return { ...base, archetype: ess ? 'Truck operator (essential goods)' : 'Truck operator (non-essential freight)', occupation: 'Inter-state truck operator', age: c.int(28, 58), monthlyIncomeINR: c.int(28, 45) * 1000, dailyWage: true, sector: 'logistics', employer: 'self', vehicle: { type: 'truck_hgv', fuel: c.pick(['diesel', 'diesel', 'diesel', 'cng', 'lng']), bsNorm: c.pick(['BS4', 'BS4', 'BS6']), ageYears: c.int(3, 13), registeredIn: c.pick(['HR', 'UP', 'other', 'DL']), commercial: true, carriesEssentialGoods: ess }, commuteMode: 'own_vehicle', commuteKm: c.int(150, 400) }; } },
  { key: 'construction_labour', n: 9, locs: ['sangam', 'seelampur', 'narela', 'burari', 'mangolpuri', 'uttam', 'jamia', 'dwarka', 'badarpur'], make: (c) => ({ ...base, female: c.chance(0.35), archetype: 'Construction daily-wage worker', occupation: c.pick(['Mason', 'Construction labourer', 'Bar bender', 'Painter']), age: c.int(20, 55), monthlyIncomeINR: c.int(11, 17) * 1000, dailyWage: true, sector: 'construction', employer: 'informal', vehicle: noVehicle, commuteMode: c.pick(['bus', 'walk', 'cycle']), commuteKm: c.int(3, 18), construction: c.pick(['private_building', 'private_building', 'private_building', 'public_linear', 'hospital_defence']), children: { count: c.int(0, 3), youngestClass: c.int(0, 7) } }) },
  { key: 'contractor', n: 4, locs: ['dwarka', 'rohini', 'vasant', 'mayur'], make: (c) => ({ ...base, archetype: 'Building contractor', occupation: 'Civil contractor', age: c.int(35, 60), monthlyIncomeINR: c.int(90, 220) * 1000, sector: 'construction', employer: 'self', vehicle: { type: 'car', fuel: c.pick(['diesel', 'petrol']), bsNorm: c.pick(['BS4', 'BS6']), ageYears: c.int(2, 9), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(15, 40), construction: c.pick(['private_building', 'private_building', 'public_linear']), usesDieselGenerator: c.chance(0.6), children: { count: c.int(1, 2), youngestClass: c.int(2, 12) } }) },
  { key: 'it_car', n: 10, locs: ['dwarka', 'vasant', 'saket', 'rohini', 'mayur', 'janakpuri', 'kapashera', 'dnd', 'pitampura', 'kalkaji'], make: (c) => ({ ...base, female: c.chance(0.45), archetype: 'Office professional (drives)', occupation: c.pick(['Software engineer', 'Product manager', 'Chartered accountant', 'Consultant']), age: c.int(25, 45), monthlyIncomeINR: c.int(70, 240) * 1000, sector: 'it_services', employer: 'private', canWorkFromHome: c.chance(0.8), vehicle: { type: 'car', fuel: c.pick(['petrol', 'petrol', 'diesel', 'diesel', 'cng', 'electric']), bsNorm: c.pick(['BS3', 'BS4', 'BS4', 'BS6', 'BS6']), ageYears: c.int(1, 14), registeredIn: c.pick(['DL', 'DL', 'HR', 'UP']), commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(12, 38), children: { count: c.int(0, 2), youngestClass: c.int(0, 10) } }) },
  { key: 'it_metro', n: 6, locs: ['laxmi', 'uttam', 'rajouri', 'kalkaji', 'civil', 'nehru'], make: (c) => ({ ...base, female: c.chance(0.5), archetype: 'Office professional (metro)', occupation: c.pick(['Analyst', 'Designer', 'HR executive', 'Bank officer']), age: c.int(23, 40), monthlyIncomeINR: c.int(40, 110) * 1000, sector: 'it_services', employer: 'private', canWorkFromHome: c.chance(0.7), vehicle: noVehicle, commuteMode: 'metro', commuteKm: c.int(8, 30) }) },
  { key: 'govt_2w', n: 7, locs: ['rkpuram', 'lodhi', 'ito', 'civil', 'shahdara', 'janakpuri', 'burari'], make: (c) => ({ ...base, female: c.chance(0.3), archetype: 'Government employee (two-wheeler)', occupation: c.pick(['MCD clerk', 'Delhi Jal Board staff', 'Section officer', 'DDA assistant']), age: c.int(28, 58), monthlyIncomeINR: c.int(38, 85) * 1000, sector: 'government', employer: 'government', canWorkFromHome: c.chance(0.4), vehicle: { type: 'two_wheeler', fuel: 'petrol', bsNorm: c.pick(['BS3', 'BS4', 'BS6']), ageYears: c.int(2, 16), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(8, 26), children: { count: c.int(0, 2), youngestClass: c.int(0, 12) } }) },
  { key: 'teacher', n: 5, locs: ['pitampura', 'mayur', 'saket', 'karol', 'dwarka'], make: (c) => ({ ...base, female: c.chance(0.75), archetype: 'School teacher', occupation: c.pick(['Primary school teacher', 'TGT science teacher', 'School principal']), age: c.int(27, 56), monthlyIncomeINR: c.int(35, 80) * 1000, sector: 'education', employer: c.pick(['government', 'private']), canWorkFromHome: false, vehicle: c.chance(0.5) ? { type: 'two_wheeler', fuel: 'petrol', bsNorm: c.pick(['BS4', 'BS6']), ageYears: c.int(2, 9), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false } : noVehicle, commuteMode: c.pick(['own_vehicle', 'bus', 'metro']), commuteKm: c.int(4, 20), children: { count: c.int(0, 2), youngestClass: c.int(0, 12) } }) },
  { key: 'parent_asthma', n: 7, locs: ['dwarka', 'vasant', 'rohini', 'punjabi', 'hauz', 'mayur', 'pitampura'], make: (c) => ({ ...base, female: c.chance(0.6), archetype: 'Parent of a young child with asthma', occupation: c.pick(['Homemaker', 'Marketing manager', 'Architect', 'Boutique owner']), age: c.int(30, 44), monthlyIncomeINR: c.int(50, 200) * 1000, sector: c.pick(['retail', 'it_services']), employer: c.pick(['private', 'self']), canWorkFromHome: c.chance(0.5), vehicle: { type: 'car', fuel: c.pick(['diesel', 'diesel', 'petrol']), bsNorm: c.pick(['BS4', 'BS4', 'BS6']), ageYears: c.int(3, 10), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(6, 24), children: { count: c.int(1, 2), youngestClass: c.int(0, 5) }, health: { respiratory: true, senior: false, disability: false } }) },
  { key: 'student', n: 6, locs: ['campus', 'campus', 'jamia', 'hauz', 'laxmi', 'kashmere'], make: (c) => ({ ...base, female: c.chance(0.5), archetype: 'University student', occupation: 'College student', age: c.int(18, 24), monthlyIncomeINR: c.int(0, 12) * 1000, sector: 'student', employer: 'none', vehicle: c.chance(0.25) ? { type: 'two_wheeler', fuel: 'petrol', bsNorm: c.pick(['BS3', 'BS4']), ageYears: c.int(5, 15), registeredIn: c.pick(['DL', 'UP', 'HR']), commercial: false, carriesEssentialGoods: false } : noVehicle, commuteMode: c.pick(['metro', 'bus', 'walk']), commuteKm: c.int(2, 22) }) },
  { key: 'vendor', n: 6, locs: ['chandni', 'lajpat', 'karol', 'seelampur', 'sangam', 'paharganj'], make: (c) => ({ ...base, female: c.chance(0.3), archetype: 'Street vendor', occupation: c.pick(['Chaat stall owner', 'Fruit vendor', 'Tea stall owner', 'Momo stall owner']), age: c.int(22, 60), monthlyIncomeINR: c.int(12, 22) * 1000, dailyWage: true, sector: 'street_vending', employer: 'self', vehicle: noVehicle, commuteMode: c.pick(['walk', 'cycle', 'bus']), commuteKm: c.int(1, 10), usesDieselGenerator: c.chance(0.2), children: { count: c.int(0, 3), youngestClass: c.int(0, 8) } }) },
  { key: 'trader', n: 6, locs: ['chandni', 'karol', 'azadpur', 'lajpat', 'nehru', 'kashmere'], make: (c) => ({ ...base, archetype: 'Wholesale trader with goods vehicle', occupation: c.pick(['Cloth wholesaler', 'Hardware trader', 'Electronics dealer', 'Mandi commission agent']), age: c.int(32, 65), monthlyIncomeINR: c.int(60, 180) * 1000, sector: 'retail', employer: 'self', vehicle: { type: 'lgv_goods', fuel: 'diesel', bsNorm: c.pick(['BS3', 'BS4', 'BS4', 'BS6']), ageYears: c.int(4, 14), registeredIn: 'DL', commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(8, 30), usesDieselGenerator: c.chance(0.5), children: { count: c.int(1, 3), youngestClass: c.int(1, 12) } }) },
  { key: 'msme_owner', n: 5, locs: ['okhla', 'bawana', 'wazirpur', 'narela', 'mundka'], make: (c) => ({ ...base, archetype: 'MSME factory owner', occupation: c.pick(['Garment unit owner', 'Steel pickling unit owner', 'Plastic moulding unit owner', 'Printing press owner']), age: c.int(35, 62), monthlyIncomeINR: c.int(120, 400) * 1000, sector: 'manufacturing', employer: 'self', vehicle: { type: 'car', fuel: c.pick(['diesel', 'petrol']), bsNorm: c.pick(['BS4', 'BS6']), ageYears: c.int(2, 10), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(10, 35), usesDieselGenerator: c.chance(0.8), children: { count: c.int(1, 2), youngestClass: c.int(3, 12) } }) },
  { key: 'factory_worker', n: 6, locs: ['okhla', 'bawana', 'wazirpur', 'narela', 'mundka', 'mangolpuri'], make: (c) => ({ ...base, female: c.chance(0.3), archetype: 'Factory worker', occupation: c.pick(['Machine operator', 'Tailor (export unit)', 'Loader', 'Packer']), age: c.int(20, 50), monthlyIncomeINR: c.int(12, 19) * 1000, dailyWage: c.chance(0.6), sector: 'manufacturing', employer: 'informal', vehicle: noVehicle, commuteMode: c.pick(['bus', 'cycle', 'walk']), commuteKm: c.int(2, 15), children: { count: c.int(0, 3), youngestClass: c.int(0, 9) } }) },
  { key: 'gig_rider', n: 7, locs: ['laxmi', 'saket', 'rajouri', 'rohini', 'kalkaji', 'cp', 'dwarka'], make: (c) => { const ev = c.chance(0.3); return { ...base, archetype: ev ? 'Delivery rider (electric scooter)' : 'Delivery rider (petrol bike)', occupation: c.pick(['Food delivery partner', 'Quick-commerce rider', 'Courier rider']), age: c.int(19, 38), monthlyIncomeINR: c.int(15, 26) * 1000, dailyWage: true, sector: 'gig_delivery', employer: 'informal', vehicle: { type: 'two_wheeler', fuel: ev ? 'electric' : 'petrol', bsNorm: ev ? 'NA' : c.pick(['BS3', 'BS4', 'BS4', 'BS6']), ageYears: c.int(1, 13), registeredIn: c.pick(['DL', 'DL', 'UP', 'HR']), commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(70, 140) }; } },
  { key: 'healthcare', n: 5, locs: ['lodhi', 'saket', 'civil', 'rkpuram', 'shahdara'], make: (c) => ({ ...base, female: c.chance(0.6), archetype: 'Hospital staff (essential service)', occupation: c.pick(['Resident doctor', 'Staff nurse', 'Ambulance driver', 'Lab technician']), age: c.int(25, 55), monthlyIncomeINR: c.int(30, 150) * 1000, sector: 'healthcare', employer: c.pick(['government', 'private']), essentialService: true, vehicle: { type: 'car', fuel: c.pick(['petrol', 'diesel']), bsNorm: c.pick(['BS3', 'BS4', 'BS6']), ageYears: c.int(2, 14), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(5, 25) }) },
  { key: 'senior', n: 5, locs: ['lodhi', 'civil', 'punjabi', 'hauz', 'mayur'], make: (c) => ({ ...base, female: c.chance(0.5), archetype: 'Retired senior with respiratory illness', occupation: 'Retired', age: c.int(66, 84), monthlyIncomeINR: c.int(20, 70) * 1000, sector: 'retired', employer: 'none', worksInDelhi: false, vehicle: c.chance(0.4) ? { type: 'car', fuel: 'petrol', bsNorm: c.pick(['BS3', 'BS4']), ageYears: c.int(8, 15), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false } : noVehicle, commuteMode: 'walk', commuteKm: 1, health: { respiratory: true, senior: true, disability: false } }) },
  { key: 'domestic', n: 5, locs: ['sangam', 'seelampur', 'jamia', 'mangolpuri', 'uttam'], make: (c) => ({ ...base, female: true, archetype: 'Domestic worker', occupation: 'Domestic worker', age: c.int(22, 55), monthlyIncomeINR: c.int(9, 15) * 1000, sector: 'domestic_work', employer: 'informal', vehicle: noVehicle, commuteMode: c.pick(['bus', 'walk']), commuteKm: c.int(2, 14), children: { count: c.int(1, 3), youngestClass: c.int(0, 8) } }) },
  { key: 'bus_driver', n: 3, locs: ['kashmere', 'anand', 'najafgarh'], make: (c) => ({ ...base, archetype: 'Bus driver', occupation: c.pick(['DTC bus driver', 'Inter-state bus driver', 'School bus driver']), age: c.int(30, 56), monthlyIncomeINR: c.int(24, 40) * 1000, sector: 'transport', employer: c.pick(['government', 'private']), vehicle: { type: 'bus', fuel: c.pick(['cng', 'electric', 'diesel']), bsNorm: c.pick(['BS4', 'BS6']), ageYears: c.int(2, 11), registeredIn: c.pick(['DL', 'UP', 'HR']), commercial: true, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(100, 220) }) },
  { key: 'pwd', n: 3, locs: ['rkpuram', 'rohini', 'laxmi'], make: (c) => ({ ...base, female: c.chance(0.4), archetype: 'Person with disability (adapted car)', occupation: c.pick(['Bank officer', 'Lawyer', 'Accountant']), age: c.int(30, 58), monthlyIncomeINR: c.int(45, 120) * 1000, sector: c.pick(['government', 'it_services']), employer: c.pick(['government', 'private']), canWorkFromHome: c.chance(0.4), vehicle: { type: 'car', fuel: c.pick(['petrol', 'diesel']), bsNorm: c.pick(['BS3', 'BS4']), ageYears: c.int(7, 15), registeredIn: 'DL', commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(6, 22), health: { respiratory: false, senior: false, disability: true } }) },
  { key: 'mgv', n: 8, locs: ['azadpur', 'ghazipur', 'okhla', 'singhu', 'kapashera', 'mundka'], make: (c) => { const ess = c.chance(0.5); return { ...base, archetype: ess ? 'Medium goods vehicle (essential supplies)' : 'Medium goods vehicle (general freight)', occupation: ess ? 'Foodgrain / medicine supply driver' : 'Furniture & hardware freight driver', age: c.int(26, 56), monthlyIncomeINR: c.int(22, 34) * 1000, dailyWage: true, sector: 'logistics', employer: c.pick(['self', 'informal']), vehicle: { type: 'mgv_goods', fuel: 'diesel', bsNorm: c.pick(['BS3', 'BS4', 'BS4', 'BS6']), ageYears: c.int(4, 14), registeredIn: c.pick(['DL', 'DL', 'HR', 'UP']), commercial: true, carriesEssentialGoods: ess }, commuteMode: 'own_vehicle', commuteKm: c.int(80, 180) }; } },
  { key: 'ncr_local', n: 8, locs: ['singhu', 'singhu', 'singhu', 'kapashera', 'singhu', 'dnd', 'ghazipur', 'singhu'], make: (c) => ({ ...base, female: c.chance(0.4), archetype: 'NCR resident who drives within their own district', occupation: c.pick(['Shop owner', 'Factory supervisor', 'Property dealer', 'School administrator']), age: c.int(28, 58), monthlyIncomeINR: c.int(35, 110) * 1000, sector: c.pick(['retail', 'manufacturing', 'education']), employer: c.pick(['self', 'private']), worksInDelhi: false, vehicle: { type: 'car', fuel: c.pick(['diesel', 'petrol']), bsNorm: c.pick(['BS3', 'BS4', 'BS4']), ageYears: c.int(7, 15), registeredIn: c.pick(['HR', 'UP']), commercial: false, carriesEssentialGoods: false }, commuteMode: 'own_vehicle', commuteKm: c.int(6, 25), children: { count: c.int(0, 2), youngestClass: c.int(0, 12) } }) },
];

function build(): DelhiPersona[] {
  const r = rng(20261215);
  const c: Ctx = {
    r,
    pick: (xs) => xs[Math.floor(r() * xs.length)],
    int: (a, b) => a + Math.floor(r() * (b - a + 1)),
    chance: (p) => r() < p,
  };
  const out: DelhiPersona[] = [];
  const usedNames = new Set<string>();
  for (const a of A) {
    for (let i = 0; i < a.n; i++) {
      const loc = L[a.locs[i % a.locs.length]];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { female, ...d } = a.make(c) as any;
      const isF = female ?? false;
      let name = '';
      do { name = `${c.pick(isF ? FIRST_F : FIRST_M)} ${c.pick(LAST)}`; } while (usedNames.has(name));
      usedNames.add(name);
      if (d.children.count === 0) d.children = { count: 0, youngestClass: null };
      out.push({
        ...d,
        group: loc.district,
        id: `p${String(out.length + 1).padStart(3, '0')}`,
        name,
        locality: loc.name,
        residesIn: loc.region ?? 'Delhi',
        // jitter so beacons in one locality don't stack
        lon: loc.lon + (r() - 0.5) * 0.018,
        lat: loc.lat + (r() - 0.5) * 0.016,
      } as DelhiPersona);
    }
  }
  return out;
}

/** The wider population the compiled law runs on: same archetype mix, spread around each locality. */
function buildCrowd(n: number): DelhiPersona[] {
  const r = rng(77001);
  const c: Ctx = {
    r,
    pick: (xs) => xs[Math.floor(r() * xs.length)],
    int: (a, b) => a + Math.floor(r() * (b - a + 1)),
    chance: (p) => r() < p,
  };
  const total = A.reduce((t, a) => t + a.n, 0);
  const out: DelhiPersona[] = [];
  for (let i = 0; i < n; i++) {
    let x = r() * total;
    let a = A[0];
    for (const cand of A) { x -= cand.n; if (x <= 0) { a = cand; break; } }
    const loc = L[c.pick(a.locs)];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { female, ...d } = a.make(c) as any;
    if (d.children.count === 0) d.children = { count: 0, youngestClass: null };
    const border = !!loc.region;
    const spread = border ? 0.012 : 0.05;
    out.push({
      ...d, group: loc.district, id: `c${i}`, name: `${c.pick(female ? FIRST_F : FIRST_M)} ${c.pick(LAST)}`, locality: loc.name, residesIn: loc.region ?? 'Delhi',
      lon: loc.lon + (r() + r() - 1) * spread, lat: loc.lat + (r() + r() - 1) * spread * 0.9,
    } as DelhiPersona);
  }
  return out;
}

export const DELHI_PERSONAS: DelhiPersona[] = build();
export const DELHI_CROWD: DelhiPersona[] = buildCrowd(10000);

export const DELHI_SCHEMA_DOC = `interface Persona {
  id: string; name: string; age: number; occupation: string; locality: string;
  residesIn: 'Delhi' | 'Gurugram' | 'Noida' | 'Ghaziabad' | 'Faridabad' | 'Sonipat'; // home district. Noida = Gautam Budh Nagar district. All are in the NCR.
  worksInDelhi: boolean;         // true: their daily work / driving happens in or into Delhi. false: they stay inside their home district.
  monthlyIncomeINR: number;
  dailyWage: boolean;            // earns only on days worked
  sector: 'construction' | 'logistics' | 'retail' | 'it_services' | 'government' | 'education' | 'healthcare' | 'manufacturing' | 'street_vending' | 'domestic_work' | 'transport' | 'student' | 'retired' | 'gig_delivery';
  employer: 'private' | 'government' | 'self' | 'informal' | 'none';
  canWorkFromHome: boolean;
  essentialService: boolean;     // hospital / emergency / utility staff
  vehicle: {                     // the vehicle they own or drive for a living
    type: 'none' | 'two_wheeler' | 'car' | 'auto_rickshaw' | 'taxi' | 'lgv_goods' | 'mgv_goods' | 'truck_hgv' | 'bus';
    //  car and taxi are 4-wheeler Light Motor Vehicles (LMV); lgv_goods = Light Goods Vehicle (LCV/LGV); mgv_goods = Medium Goods Vehicle; truck_hgv = Heavy Goods Vehicle / truck
    fuel: 'none' | 'petrol' | 'diesel' | 'cng' | 'lng' | 'electric';
    bsNorm: 'NA' | 'BS3' | 'BS4' | 'BS6';   // emission standard; NA for electric / no vehicle
    ageYears: number;
    registeredIn: 'NA' | 'DL' | 'HR' | 'UP' | 'other';  // DL = Delhi-registered; anything else is registered outside Delhi
    commercial: boolean;
    carriesEssentialGoods: boolean; // carries essential commodities or provides essential services
  };
  commuteMode: 'own_vehicle' | 'metro' | 'bus' | 'auto' | 'walk' | 'cycle' | 'wfh';
  commuteKm: number;
  construction: 'none' | 'private_building' | 'public_linear' | 'hospital_defence'; // kind of construction site they work on or run. public_linear = highways, roads, flyovers, metro, pipelines, power transmission. hospital_defence = healthcare, defence, railway, airport, sanitation projects.
  usesDieselGenerator: boolean;
  children: { count: number; youngestClass: number | null }; // school class of youngest child: 0 = nursery/KG, 1..12; null if no children
  health: { respiratory: boolean; senior: boolean; disability: boolean }; // disability=true means their car is specially adapted and for personal use
}`;
