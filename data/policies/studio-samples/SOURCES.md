# Official Policy Studio Samples — Sources & Verification

All sample files in this directory contain verbatim text extracted from official Indian government PDFs or PIB HTML press releases (fetched `2026-12-15`). Raw downloaded source files are archived in `data/policies/studio-samples/raw/`.

## Sample Files Summary

| Set | File | Scope | Authority | Document & Date | Word Count (body) | Source URL |
| --- | --- | --- | --- | --- | ---: | --- |
| 1. Delhi-NCR End-of-Life Vehicles | `elv-A.md` | Delhi-NCR | Commission for Air Quality Management in NCR and Adjoining Areas (CAQM) | Statutory Direction No. 89, dated 23.04.2025 | 1,357 | https://caqm.nic.in/FileUploadDomain/WebsiteDocument/Home/News/Direction%20No-898c0787f7-417b-4b2c-a8d5-7bbfe01c41aa.pdf |
| 1. Delhi-NCR End-of-Life Vehicles | `elv-B.md` | Delhi-NCR | Press Information Bureau (PIB Delhi), Ministry of Environment, Forest and Climate Change (reporting CAQM 24th Meeting amendment) | Press Release ID 2143268, dated 08 July 2025 | 916 | https://www.pib.gov.in/Pressreleaseshare.aspx?PRID=2143268 |
| 2. All-India PM-KISAN | `pmkisan-A.md` | All-India | Government of India, Ministry of Agriculture and Farmers Welfare | PM-KISAN Operational Guidelines (effective 01.12.2018, FY 2018-19) | 3,335 | https://pmkisan.gov.in/Documents/OPERATIONAL%20GUIDELINES.pdf |
| 2. All-India PM-KISAN | `pmkisan-B.md` | All-India | Ministry of Agriculture & Farmers' Welfare, DAC&FW | PM-KISAN Operational Guidelines (Revised as on 29.03.2020) | 4,327 | https://pmkisan.gov.in/Documents/RevisedPM-KISANOperationalGuidelines(English).pdf |
| 3. Delhi-NCR Electric Vehicles Policy | `delhi-ev-A.md` | Delhi-NCR | Government of NCT of Delhi (Transport Department) | Notification File No. DC/OPS/TPT/1260/2018/38704, dated 07.08.2020 (Delhi Electric Vehicles Policy, 2020) | 4,631 | https://www.nsws.gov.in/s3fs/2022-12/Delhi%20Electric%20Vehicles%20Policy%202020.pdf |
| 3. Delhi-NCR Electric Vehicles Policy | `delhi-ev-B.md` | Delhi-NCR | Government of NCT of Delhi (Transport Department) | Delhi Gazette Extraordinary No. 169 (Part IV), Notification F. No. JC/EV/TPT/2026/02/281, dated 30 June 2026 (Delhi Electric Vehicles Policy, 2026, effective 01.07.2026) | 4,247 | https://transport.delhi.gov.in/sites/default/files/Transport/marquee-files/delhi_ev_policy_2026-30.pdf |

## Key Differences Between A (Before) and B (After)

- **Set 1 (`elv-A.md` vs `elv-B.md` — CAQM Direction No. 89 on End-of-Life Vehicles):** `elv-B.md` partially amends **clause (ii)** of Direction No. 89 (`23.04.2025`), deferring the denial of fuel via ANPR cameras at fuel stations in the NCT of Delhi from `01.07.2025` to `01.11.2025` to align simultaneous enforcement with the 5 high-vehicle-density NCR districts (Gurugram, Faridabad, Ghaziabad, Gautam Budh Nagar, and Sonipat), while keeping `01.04.2026` for the rest of NCR.
- **Set 2 (`pmkisan-A.md` vs `pmkisan-B.md` — PM-KISAN Operational Guidelines):** Clauses **1, 2, and 3** (and **5.1–5.6**) of `pmkisan-B.md` replace clauses **1, 2.1, 2.2(a), 2.3, and 3.1–3.5** of `pmkisan-A.md` by removing the 2-hectare Small and Marginal Farmer landholding cap so that all landholding farmer families receive Rs. 6,000/year, while clause **4.1(c)** (added alongside the renumbered exclusions in **4.1(a)–(b)**, formerly **2.4.1**) newly excludes Non-Resident Indian (NRI) landholding farmer families from new enrolments.
- **Set 3 (`delhi-ev-A.md` vs `delhi-ev-B.md` — Delhi Electric Vehicles Policy 2020 vs 2026):** Clauses **4.2.1–4.2.2, 4.3.1, 4.4.1, 4.6.1–4.6.5, 4.7.1–4.7.3, and 8.1.1–8.2.1** of `delhi-ev-B.md` replace clauses **4.1.6–4.1.7, 4.2.3–4.2.4, 4.5.2, 4.5.4, 4.6.1, and 5.1** of `delhi-ev-A.md` by introducing a ₹2.25 lakh ex-showroom cap and Year 1–3 tapering purchase incentives for e-2Ws (₹10,000/kWh up to ₹30,000 in Year 1 vs flat ₹5,000/kWh), raising L5M e-auto and N1 e-truck purchase subsidies and BS-IV scrapping incentives (including ₹1,00,000 for non-transport e-cars ≤ ₹30 lakh), removing road-tax/registration-fee exemptions for electric cars priced above ₹30 lakh (**4.7.3** vs universal BEV waiver in **5.1**), and mandating EV-only new registrations for L5 3Ws and N1 goods carriers from `01.01.2027` (**8.1.1–8.1.2**) and 2Ws from `01.04.2028` (**8.2.1**).

## Notes on Extraction & Unobtained Documents

1. **CAQM Direction No. 89 July 2025 Amendment standalone PDF (not directly obtained):** The standalone CAQM PDF for the 08 July 2025 amendment (`F. No. A-11011/07/2021/CAQM-VP.Vol.IV/1382(DT)`) could not be downloaded directly from `caqm.nic.in` because legacy `WriteReadData/LINKS/` URLs now return the portal's HTML shell and the current CAQM website loads its Directions listing via an encrypted backend API (not probed). Instead, `elv-B.md` uses the official Government of India PIB Press Release (`PRID=2143268`, dated `08 JUL 2025`, Ministry of Environment, Forest and Climate Change), which reports the 24th CAQM meeting decision and reproduces the amended **clause (ii)** verbatim. Note also that CAQM later issued a separate order on `17.10.2025` keeping Direction No. 89 (as amended) in abeyance following the Supreme Court's interim order dated `12.08.2025`.
2. **CAQM Direction No. 89 original PDF (`elv-A.md`) embedded OCR layer:** The official PDF hosted on `caqm.nic.in` (`raw/caqm-dir89-orig.pdf`) is a scanned document to which CAQM applied an embedded text/OCR layer. `pdftotext -layout` extracts all 6 pages directly from that embedded text layer, including minor OCR character artifacts present in CAQM's PDF (e.g., `23.o4.2o2s`, `ol..o7.2o25`, `Air euality`). No text was altered, guessed, or manually re-typed; only repeated running headers, page numbers/signature smudges, and the trailing distribution list were removed.
3. **Delhi EV Policy 2020 URL on `transport.delhi.gov.in` (404):** The older link `https://transport.delhi.gov.in/sites/default/files/All-PDF/Delhi_Electric_Vehicles_Policy_2020.pdf` returned HTTP 404. The verbatim official notification PDF (`File No. DC/OPS/TPT/1260/2018/38704`, dated `07.08.2020`) was obtained instead from the Government of India's National Single Window System (`nsws.gov.in`).

## Added 2026-12-18: single-document examples

Each file below is one official document (`<slug>-B.md`, no `-A.md`), so Scenario Studio compares it with "nothing in force", except rural jobs, whose `rural-jobs-A.md` is the MGNREGA 2005 Act it replaces (as enacted, Chapters I to III and Schedules I and II; copy hosted by PRS Legislative Research, https://prsindia.org/files/bills_acts/acts_parliament/2005/the-national-rural-employment-guarantee-act-2005.pdf). All were fetched on `2026-12-18`; each file's header names its exact source and how it was extracted.

| Example | File | Authority and document | Source URL |
| --- | --- | --- | --- |
| India · GST 2.0 rate cuts | `gst-B.md` | Directorate of Commercial Taxes, Government of West Bengal: synopsis of the 56th GST Council recommendations on rates (Part B), 09.09.2025 | https://comtax.wb.gov.in/GST/GST_PPU/Major%20recommendations_56th%20GSTCM%20Part%20B_20250909.pdf |
| India · The four Labour Codes | `labour-B.md` | PIB, Ministry of Labour & Employment, Press Release ID 2192463, 21 Nov 2025 | https://pib.gov.in/PressReleasePage.aspx?PRID=2192463 |
| Delhi · Odd-even road rationing | `odd-even-B.md` | GNCTD Transport Department, Notification No. F.3(218)/MRTS/Tpt./2015/83, 11.04.2016 | https://dtc.delhi.gov.in/sites/default/files/DTC/circulars-orders/odd_even.pdf |
| India · Online gaming ban | `gaming-B.md` | Gazette of India Extraordinary, Part II Section 2, No. 17, 20 Aug 2025: the Promotion and Regulation of Online Gaming Bill, 2025 as introduced (enacted unchanged in substance as Act No. 32 of 2025, 22 Aug 2025) | https://egazette.gov.in/WriteReadData/2025/265615.pdf |
| India · Unified Pension Scheme | `ups-B.md` | Prime Minister's Office (pmindia.gov.in), Cabinet decision of 24 Aug 2024 | https://www.pmindia.gov.in/en/news_updates/cabinet-approves-unified-pension-scheme/ |
| India · VB-G RAM G rural jobs law | `rural-jobs-B.md` | PIB explainer "Viksit Bharat - G RAM G Act 2025: Reforming MGNREGA for Viksit Bharat", 22 Dec 2025 | https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/dec/doc20251222741501.pdf |

Notes:

- **GST:** the West Bengal synopsis is a state government's compilation of the Council's rate recommendations ("only major commodities are listed"), not the CBIC rate notifications themselves, which run to hundreds of entries.
- **Online gaming:** the gazette copy of the Act as assented (Part II Section 1, No. 37, `265635`) extracts with overlapping text layers, so the Bill as introduced is used instead.
- **UPS and rural jobs:** the gazette notification of the UPS (F. No. FX-1/3/2024-PR) and the India Code copy of the VB-G RAM G Act could not be downloaded (the pages are script-rendered or refuse automated requests), so the official Cabinet release and PIB explainer are used. Both summarise the instrument rather than reproduce it.
- **Not included:** Delhi's free-electricity subsidy and the Pink Saheli card for free bus travel had no official order text that could be fetched.
