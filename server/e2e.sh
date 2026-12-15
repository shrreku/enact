#!/bin/bash
# End-to-end API check: compile A and B (cache), then run the swarm. Usage: e2e.sh <scenarioId> [fresh]
S=${1:-delhi-grap}; API=${API:-http://localhost:8787}
KEYS=$(curl -sN -X POST $API/api/compile -H 'Content-Type: application/json' -d "{\"scenarioId\":\"$S\"}" | grep '"type":"done"' | sed 's/^data: //' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const s=JSON.parse(d).compiled;for(const c of Object.values(s))console.error(c.versionId,'| rules',c.rules.length,'quotes',c.stats.quotesVerified+'/'+c.stats.quotesTotal,'golden',c.golden?c.golden.passed+'/'+c.golden.total:'-','errs',c.stats.runtimeErrors,c.stats.parseError||'',c.cached?'(cached)':'');console.log(s.A.key+' '+s.B.key)})")
A=${KEYS% *}; B=${KEYS#* }
curl -sN -X POST $API/api/swarm -H 'Content-Type: application/json' -d "{\"scenarioId\":\"$S\",\"aKey\":\"$A\",\"bKey\":\"$B\",\"ctx\":{\"stage\":4}${2:+,\"fresh\":true}}" | sed 's/^data: //' | node -e "
const rl=require('readline').createInterface({input:process.stdin});const t0=Date.now();
rl.on('line',l=>{if(!l.trim())return;const e=JSON.parse(l);const t=((Date.now()-t0)/1000).toFixed(1);
if(e.type==='plan')console.log(t,'plan',e.groups.map(g=>g.group+':'+g.personaIds.length).join(', '));
else if(e.type==='worker_done')console.log(t,'worker_done',e.group,e.reactions.length,e.ms+'ms');
else if(e.type==='worker_error'||e.type==='error')console.log(t,e.type,e.group||'',e.error);
else if(e.type==='lead_start')console.log(t,'lead_start');
else if(e.type==='done'){const r=e.result;console.log(t,'done',JSON.stringify(r.stats),r.cached?'(cached)':'');console.log('HEADLINE',r.synthesis.headline);for(const l of r.synthesis.loopholes)console.log(' -',l.severity,l.title,'|',l.clauseGap,'|',l.personaIds.length);console.log('AMEND',r.synthesis.amendmentText.slice(0,500));console.log('TOWNHALL',r.synthesis.townhall.group);for(const x of r.synthesis.townhall.lines)console.log('  ',x.personaId,x.text);const rs=Object.values(r.reactions);console.log('sample',JSON.stringify(rs.slice(0,3)))}})"
