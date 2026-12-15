import type { GoldenCase, Impact, Outcome, Persona } from '../types';
import { registerScenario, type ScenarioDef } from './index';

// India · Union Budget personal income tax. Same engine, different document, population and map.

interface Taxpayer extends Persona {
  state: string;
  incomeType: 'salaried' | 'business' | 'pension' | 'gig' | 'agricultural';
  annualIncomeINR: number; // gross income for the year from incomeType
  taxRegime: 'new' | 'old';
  isSeniorCitizen: boolean; // 60 or older
  deductions: { section80C: number; section80D: number; homeLoanInterest: number; hraExemption: number };
  bankInterestIncomeINR: number;
  monthlyRentPaidINR: number;
  agriculturalIncomeINR: number;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CITIES: [string, string, number, number][] = [
  ['Mumbai', 'Maharashtra', 72.88, 19.08], ['Pune', 'Maharashtra', 73.86, 18.52], ['Nagpur', 'Maharashtra', 79.09, 21.15], ['Delhi', 'Delhi', 77.21, 28.61],
  ['Bengaluru', 'Karnataka', 77.59, 12.97], ['Mysuru', 'Karnataka', 76.64, 12.3], ['Chennai', 'Tamil Nadu', 80.27, 13.08], ['Coimbatore', 'Tamil Nadu', 76.96, 11.02],
  ['Kolkata', 'West Bengal', 88.36, 22.57], ['Siliguri', 'West Bengal', 88.43, 26.73], ['Lucknow', 'Uttar Pradesh', 80.95, 26.85], ['Varanasi', 'Uttar Pradesh', 82.97, 25.32], ['Noida', 'Uttar Pradesh', 77.39, 28.54],
  ['Ahmedabad', 'Gujarat', 72.57, 23.02], ['Surat', 'Gujarat', 72.83, 21.17], ['Jaipur', 'Rajasthan', 75.79, 26.91], ['Jodhpur', 'Rajasthan', 73.02, 26.24],
  ['Kochi', 'Kerala', 76.27, 9.93], ['Thiruvananthapuram', 'Kerala', 76.94, 8.52], ['Hyderabad', 'Telangana', 78.49, 17.39], ['Visakhapatnam', 'Andhra Pradesh', 83.22, 17.69],
  ['Ludhiana', 'Punjab', 75.86, 30.9], ['Patna', 'Bihar', 85.14, 25.59], ['Bhopal', 'Madhya Pradesh', 77.41, 23.26], ['Indore', 'Madhya Pradesh', 75.86, 22.72],
  ['Guwahati', 'Assam', 91.74, 26.14], ['Bhubaneswar', 'Odisha', 85.82, 20.3], ['Gurugram', 'Haryana', 77.03, 28.46], ['Ranchi', 'Jharkhand', 85.31, 23.34],
  ['Raipur', 'Chhattisgarh', 81.63, 21.25], ['Dehradun', 'Uttarakhand', 78.03, 30.32], ['Panaji', 'Goa', 73.83, 15.49], ['Shimla', 'Himachal Pradesh', 77.17, 31.1], ['Srinagar', 'Jammu and Kashmir', 74.8, 34.08],
];

const FIRST = ['Aarav', 'Priya', 'Rohan', 'Ananya', 'Vikram', 'Sneha', 'Arjun', 'Kavya', 'Rahul', 'Meera', 'Sanjay', 'Divya', 'Imran', 'Fatima', 'Harpreet', 'Lakshmi', 'Suresh', 'Anjali', 'Debashish', 'Nandini', 'Karthik', 'Pooja', 'Manoj', 'Shreya'];
const LAST = ['Sharma', 'Iyer', 'Patel', 'Reddy', 'Banerjee', 'Singh', 'Nair', 'Khan', 'Deshmukh', 'Gupta', 'Das', 'Rao', 'Joshi', 'Menon', 'Chaudhary', 'Pillai', 'Mehta', 'Bose', 'Kulkarni', 'Yadav'];

// [occupation, incomeType, income range in lakh, senior]
const KINDS: [string, Taxpayer['incomeType'], number, number, boolean][] = [
  ['Delivery partner', 'gig', 2.4, 4.5, false], ['School teacher', 'salaried', 4.5, 9, false], ['Bank clerk', 'salaried', 6, 11, false], ['Staff nurse', 'salaried', 4, 8.5, false],
  ['Junior software engineer', 'salaried', 9, 13.5, false], ['Software engineer', 'salaried', 12, 19, false], ['Senior engineering manager', 'salaried', 24, 60, false], ['Government officer', 'salaried', 10, 22, false],
  ['Kirana shop owner', 'business', 5, 14, false], ['Garment trader', 'business', 12, 40, false], ['Chartered accountant', 'business', 15, 45, false], ['Startup founder', 'salaried', 30, 140, false],
  ['Retired schoolteacher', 'pension', 3.5, 7.5, true], ['Retired PSU officer', 'pension', 8, 16, true], ['Farmer with a side shop', 'agricultural', 3, 9, false], ['Factory supervisor', 'salaried', 5.5, 10.5, false],
  ['Marketing manager', 'salaried', 14, 28, false], ['Doctor (private practice)', 'business', 18, 70, false], ['Call-centre executive', 'salaried', 3, 6, false], ['Senior citizen living on FD interest', 'pension', 4, 12, true],
];

function build(seed: number, perCity: number, prefix: string, spread: number): Taxpayer[] {
  const r = rng(seed);
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const out: Taxpayer[] = [];
  const used = new Set<string>();
  for (let i = 0; i < CITIES.length; i++) {
    const [city, state, lon, lat] = CITIES[i];
    for (let j = 0; j < perCity; j++) {
      const [occupation, incomeType, lo, hi, senior] = KINDS[perCity > 4 ? Math.floor(r() * KINDS.length) : (i * 3 + j * 7) % KINDS.length];
      const income = Math.round(((lo + r() * (hi - lo)) * 100000) / 5000) * 5000;
      const old = !senior ? r() < 0.22 : r() < 0.4;
      let name = '';
      do { name = `${FIRST[int(0, FIRST.length - 1)]} ${LAST[int(0, LAST.length - 1)]}`; } while (perCity <= 4 && used.has(name));
      used.add(name);
      const agri = incomeType === 'agricultural';
      out.push({
        id: `${prefix}${String(out.length + 1).padStart(3, '0')}`, name, age: senior ? int(61, 78) : int(24, 56), occupation, archetype: occupation,
        locality: `${city}, ${state}`, group: state, state, lon: lon + (r() + r() - 1) * spread, lat: lat + (r() + r() - 1) * spread * 0.9,
        monthlyIncomeINR: Math.round(income / 12), incomeType, annualIncomeINR: agri ? Math.round(income * 0.4) : income, taxRegime: old ? 'old' : 'new', isSeniorCitizen: senior,
        deductions: old ? { section80C: int(6, 15) * 10000, section80D: int(0, 5) * 10000, homeLoanInterest: r() < 0.4 ? int(8, 20) * 10000 : 0, hraExemption: incomeType === 'salaried' ? int(0, 18) * 10000 : 0 } : { section80C: 0, section80D: 0, homeLoanInterest: 0, hraExemption: 0 },
        bankInterestIncomeINR: senior ? int(4, 30) * 10000 : int(0, 6) * 5000,
        monthlyRentPaidINR: r() < 0.45 ? int(8, 70) * 1000 : 0,
        agriculturalIncomeINR: agri ? Math.round(income * 0.6) : 0,
      });
    }
  }
  return out;
}

function impact(p: Persona, o: Outcome): Impact {
  const tax = Number(o.amounts?.annualTaxINR ?? 0);
  const income = Math.max(1, Number((p as Taxpayer).annualIncomeINR));
  return { moneyINR: -Math.round(tax / 12), commuteDeltaMin: 0, emissions: 0, emissionsWeight: 0, pain: Math.min(1, (tax / income) * 3.2) };
}

const T_BASE = { name: 'Test taxpayer', age: 35, occupation: 'Test', state: 'Karnataka', incomeType: 'salaried', annualIncomeINR: 0, bankInterestIncomeINR: 0, agriculturalIncomeINR: 0, taxRegime: 'new', isSeniorCitizen: false, deductions: { section80C: 0, section80D: 0, homeLoanInterest: 0, hraExemption: 0 }, monthlyRentPaidINR: 0 };
const tc = (id: string, version: string, label: string, over: Record<string, unknown>, tax: number, why: string): GoldenCase => ({ id, version, label, ctx: {}, persona: { ...T_BASE, ...over }, expect: { amounts: { annualTaxINR: tax } }, why });
// Hand-computed from the slab tables, standard deduction, rebate and marginal-relief text, plus 4% cess.
const GOLDEN: GoldenCase[] = [
  tc('t1a', 'A', 'Salaried, ₹10 lakh, new regime', { annualIncomeINR: 1000000 }, 44200, '₹9.25 lakh after ₹75,000 standard deduction: 5% of 4 lakh + 10% of 2.25 lakh = ₹42,500, plus cess'),
  tc('t2a', 'A', 'Salaried, ₹20 lakh, new regime', { annualIncomeINR: 2000000 }, 278200, '₹19.25 lakh taxable on the 2024 slabs = ₹2,67,500, plus cess'),
  tc('t3a', 'A', 'Business income ₹10 lakh, new regime', { incomeType: 'business', annualIncomeINR: 1000000 }, 52000, 'no standard deduction for business income: 20,000 + 30,000 = ₹50,000, plus cess'),
  tc('t1b', 'B', 'Salaried, ₹12.75 lakh, new regime', { annualIncomeINR: 1275000 }, 0, '₹12 lakh after standard deduction: full rebate under section 87A'),
  tc('t2b', 'B', 'Salaried, ₹20 lakh, new regime', { annualIncomeINR: 2000000 }, 192400, '₹19.25 lakh taxable on the 2025 slabs = ₹1,85,000, plus cess'),
  tc('t3b', 'B', 'Salaried, ₹12.85 lakh, new regime (just over the rebate line)', { annualIncomeINR: 1285000 }, 10400, 'taxable ₹12.10 lakh: marginal relief caps tax at the ₹10,000 by which income exceeds ₹12 lakh, plus cess'),
  tc('t4b', 'B', 'Business income ₹10 lakh, new regime', { incomeType: 'business', annualIncomeINR: 1000000 }, 0, 'total income up to ₹12 lakh: full rebate'),
  tc('t5b', 'B', 'Business income ₹13 lakh, new regime', { incomeType: 'business', annualIncomeINR: 1300000 }, 78000, 'tax ₹75,000 is below the ₹1 lakh excess over ₹12 lakh, so no marginal relief; plus cess'),
];

const indiaBudget: ScenarioDef = {
  id: 'india-budget',
  title: 'India · Union Budget income tax',
  blurb: 'Personal income-tax provisions of the July 2024 and February 2025 Union Budgets, compiled and run on taxpayers across the states.',
  provenance: 'Budget speech and Finance Bill memorandum text from indiabudget.gov.in, extracted verbatim. Taxpayers are synthetic.',
  place: 'India',
  geo: { file: 'india_states.geojson', idProp: 'name', nameProp: 'name' },
  controls: [],
  personas: build(20260201, 4, 't', 0.3),
  crowd: build(4242, 240, 'c', 0.85),
  schemaDoc: `interface Persona {
  id: string; name: string; age: number; occupation: string; state: string;
  incomeType: 'salaried' | 'business' | 'pension' | 'gig' | 'agricultural';
  annualIncomeINR: number;        // gross income this year from incomeType, before any deduction (excludes the two fields below)
  bankInterestIncomeINR: number;  // taxable interest income, add to total income
  agriculturalIncomeINR: number;  // exempt agricultural income
  taxRegime: 'new' | 'old';       // the regime this taxpayer files under
  isSeniorCitizen: boolean;       // resident individual aged 60 or more
  deductions: { section80C: number; section80D: number; homeLoanInterest: number; hraExemption: number }; // claimable only where the regime allows
  monthlyRentPaidINR: number;
}`,
  ctxDoc: `ctx = {}  // no situational parameters`,
  outcomeDoc: `amounts (set every one):
  taxableIncomeINR — total income after the standard deduction and other deductions this document allows for the taxpayer's regime and income type
  annualTaxINR     — income tax payable for the year under this document's slabs for the taxpayer's regime, after any rebate and marginal relief the document provides, plus health and education cess at 4% (apply surcharge only if the document's text gives the rates)
flags (set every one, true or false):
  rebateApplies — a rebate provision reduces this taxpayer's tax
  zeroTax       — annualTaxINR is 0
status: 'benefited' if a rebate or relief in this document wipes out or cuts their tax, 'unaffected' if their income is below the taxable threshold anyway, 'restricted' if they pay tax.
These are annual amending documents: a provision one version states and another version does not mention (for example a standard deduction or an old-regime slab) continues unchanged, unless that other version's text changes it.
If no version gives rates for a regime, use the long-standing statutory old-regime slabs (0 up to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above; ₹3 lakh / ₹5 lakh basic exemption has NOT been assumed for seniors unless the document says so) for old-regime taxpayers and say so in the effect text.`,
  flagLabels: { rebateApplies: 'Rebate applies', zeroTax: 'Pays no income tax' },
  amountLabels: { taxableIncomeINR: 'Taxable income', annualTaxINR: 'Income tax for the year' },
  moneyUnit: '/month',
  smog: false,
  versionFiles: [
    { id: 'A', label: 'Union Budget 2024-25 (Jul 2024)', file: 'budget-0.md' },
    { id: 'B', label: 'Union Budget 2025-26 (Feb 2025)', file: 'budget-A.md' },
  ],
  golden: GOLDEN,
  impact,
};

registerScenario(indiaBudget);
