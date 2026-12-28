const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute the production planner in isolation, without Firebase/network or staff data.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('const rotaPlanner = (() => {');
const end = html.indexOf('\n})();', start);
assert.ok(start >= 0 && end > start);
const plannerSource = html.slice(start, end + '\n})();'.length);
const fields = Object.create(null);
const context = vm.createContext({
  document: { getElementById: id => fields[id] ||= { value: '', innerHTML: '' } },
  staffNames: ['Test Worker'],
  entries: [],
  escapeHTML: s => s
});
vm.runInContext(plannerSource.replace(
  'return {open,reset,refreshWorkload};',
  'globalThis.testPlanner={simulate,applyStandingRules,renderPeople,followOnJobs,setAssignment,setPeople:(p,pr)=>{people=p;profiles=pr;}};'
), context);
const { simulate, applyStandingRules, renderPeople, setPeople } = context.testPlanner;

const labels = ['Freezer','Ambient','Chiller','Veg','Freezer loading','Ambient loading','BTO','Bude Link'];
const jobStore = [0,1,2,3,0,1,4,5];
const rates = [60,60,60,60,30,30,60,60];
function worker(lock, skills, options = {}) {
  return {
    from: 1320, until: 1800, lockIndex: lock, homeIndex: jobStore[lock] ?? -1,
    nextIndex: -1, next: '', skill: labels.map((_,i) => skills.includes(i) || i === lock),
    rates: [...rates], ...options
  };
}
function cfg(roster, remaining, options = {}) {
  return { roster, remaining, start:1335, target:1800, now:null, loading:1335,
    brk:1620, brkEnd:1650, prepStart:1320, min:[2,2], max:[8,8],
    afterPicking:true, avg:[60,60,60], vegRate:60, loaderRates:[30,30], ...options };
}
function best(config) {
  let winner;
  for (let seed=0;seed<64;seed++) {
    const trial=simulate(config,seed);
    if (!winner || trial.score < winner.score) winner=trial;
  }
  return simulate(config,winner.seed,true);
}
const segment = (plan, i, job) => plan.segments[i].find(x => x.job === job);
function checkInvariants(config, plan) {
  for (let t=config.now??config.prepStart;t<config.target;t++) {
    for (const j of [4,5]) {
      const n=plan.segments.filter(ss=>ss.some(s=>s.job===labels[j]&&s.start<=t&&t<s.end)).length;
      const otherDone=plan.finish.every((f,k)=>k===5||config.remaining[k]===0||f<=t);
      const limit=j===5&&otherDone?config.roster.length:config.max[j-4];
      if(n) assert.ok(n>=config.min[j-4]&&n<=limit, 'legal loading crew');
    }
  }
  for (const [i, segments] of plan.segments.entries()) {
    for (let n=0;n<segments.length;n++) {
      const s=segments[n], j=labels.indexOf(s.job);
      assert.ok(s.start>=config.roster[i].from && s.end<=config.roster[i].until);
      if(n) assert.ok(segments[n-1].end<=s.start);
      if(j>=0) {
        assert.ok(config.roster[i].skill[j], 'must have confirmed skill');
        assert.ok(s.end<=config.brk || s.start>=config.brkEnd);
        if(j===5&&config.remaining[1]>0) assert.ok(s.start>=plan.finish[1], 'Ambient picking must finish first');
      }
    }
  }
}

test('Veg, BTO, Bude and Chiller staff join outstanding Ambient picking, then loading',()=>{
  const roster = [
    worker(3,[1,5]), worker(3,[1,5]), worker(6,[1,5]), worker(7,[1,5]),
    worker(2,[1,5]), worker(1,[5]), worker(0,[4,5]), worker(0,[4,5])
  ];
  const config = cfg(roster,[180,900,45,120,30,30,90,100]);
  const plan = best(config);
  assert.ok(Number.isFinite(plan.completion));
  for(const [i,j] of [[0,3],[1,3],[2,6],[3,7],[4,2]]) {
    assert.equal(segment(plan,i,labels[j]).end,plan.finish[j]);
    assert.equal(segment(plan,i,'Ambient').start,plan.finish[j], 'immediately reassigned');
    assert.ok(segment(plan,i,'Ambient loading'));
  }
  for (const i of [6,7]) {
    assert.equal(segment(plan,i,'Ambient loading').start,Math.max(plan.finish[0],plan.finish[4],plan.finish[1]));
    assert.ok(!segment(plan,i,'Ambient'), 'Freezer staff never switch to Ambient picking');
  }
  const baseline=best({...config,roster:roster.map((w,i)=>i<5?{...w,next:'standby'}:w)});
  assert.ok(plan.finish[1] < baseline.finish[1]);
  assert.ok(plan.completion < baseline.completion);
  checkInvariants(config,plan);
});

test('released staff can assemble a legal Ambient loading crew without permanent Ambient loaders',()=>{
  const config=cfg([worker(3,[5]),worker(6,[5]),worker(2,[5])],[0,0,15,5,0,30,20,0]);
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Ambient loading').start,1340);
  assert.equal(segment(plan,2,'Ambient loading').start,1350);
  assert.equal(segment(plan,1,'Ambient loading').start,1340);
  checkInvariants(config,plan);
});

test('untrained staff are not transferred and intentional standby is preserved',()=>{
  const config=cfg([worker(3,[]),worker(6,[1,5],{next:'standby'}),worker(1,[5]),worker(1,[5])],
    [0,180,0,20,0,10,20,0]);
  const plan=best(config);
  for (const i of [0,1]) {
    assert.ok(segment(plan,i,'Standby'));
    assert.ok(!segment(plan,i,'Ambient'));
    assert.ok(!segment(plan,i,'Ambient loading'));
  }
  checkInvariants(config,plan);
});

test('explicit next job takes priority over automatic helper assignment',()=>{
  const config=cfg([worker(6,[0,1,4,5],{next:'Freezer',nextIndex:0}),worker(0,[4]),worker(1,[5]),worker(1,[5])],
    [120,240,0,0,10,10,30,0]);
  const plan=best(config);
  assert.equal(segment(plan,0,'Freezer').start,plan.finish[6]);
  assert.ok(segment(plan,0,'Freezer loading'));
  assert.ok(!segment(plan,0,'Ambient'));
  checkInvariants(config,plan);
});

test('automatic prep assignment can help Freezer but must stay there until both jobs finish',()=>{
  const config=cfg([worker(6,[0,4,5]),worker(0,[4,5]),worker(1,[5])],
    [120,60,0,0,20,20,30,0]);
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Freezer').start,plan.finish[6]);
  assert.ok(segment(plan,0,'Freezer loading'));
  assert.ok(segment(plan,0,'Ambient loading').start>=plan.finish[4]);
  checkInvariants(config,plan);
});

test('recalculation with completed prep job and remaining Ambient work releases workers immediately',()=>{
  const config=cfg([worker(6,[1,5]),worker(3,[1,5]),worker(1,[5])],
    [0,180,0,0,0,15,0,0],{now:1450});
  const plan=best(config);
  for(const i of [0,1]) assert.equal(segment(plan,i,'Ambient').start,1450);
  checkInvariants(config,plan);
});

test('availability and breaks are respected after transfers',()=>{
  const config=cfg([worker(6,[1,5],{until:1640}),worker(7,[1,5]),worker(1,[5])],
    [0,950,0,0,0,20,20,30]);
  const plan=best(config);
  assert.ok(segment(plan,0,'Ambient'));
  assert.ok(segment(plan,0,'Break'));
  assert.ok(plan.segments[0].at(-1).end<=1640);
  checkInvariants(config,plan);
});

test('confirmed skills are visibly checked and automatic is the default follow-on',()=>{
  setPeople([{name:'Test Worker',raw:'Test Worker',role:'Manual',active:true,lock:'Veg',home:'Veg',next:'',start:'22:00',end:'06:00'}],
    {'test worker':{skills:['Ambient','Ambient loading']}});
  renderPeople();
  const html=fields.rotaPeople.innerHTML;
  assert.match(html, /data-skill="1" checked/);
  assert.match(html, /data-skill="5" checked/);
  assert.match(html, /value="" selected>Auto — help with suitable outstanding work/);
  assert.match(html, /value="standby"[^>]*>Standby/);
});

test('Freezer loaders cannot leave when vans are finished but Freezer picking continues',()=>{
  const config=cfg([worker(0,[4,5]),worker(4,[5]),worker(4,[5]),worker(1,[5]),worker(1,[5])],
    [150,10,0,0,10,10,0,0],{afterPicking:false});
  const plan=best(config);
  assert.ok(plan.finish[4]<plan.finish[0]);
  for (const i of [0,1,2]) {
    const move=segment(plan,i,'Ambient loading');
    if(move) assert.ok(move.start>=plan.finish[0]);
  }
  checkInvariants(config,plan);
});

test('manual Veg follow-on to Ambient loading is respected even when Ambient picking remains',()=>{
  const config=cfg([worker(3,[1,5],{next:'Ambient loading',nextIndex:5}),worker(1,[5])],
    [0,90,0,10,0,20,0,0]);
  const plan=best(config);
  assert.ok(!segment(plan,0,'Ambient'));
  assert.equal(segment(plan,0,'Ambient loading').start,plan.finish[1]);
  checkInvariants(config,plan);
});

test('auto-allocated early starter helps Veg from 19:00 without delaying BTO at 22:00',()=>{
  const auto=(skills, options={})=>worker(-1,skills,options);
  const vegRates=[60,60,60,228.7,30,30,60,60];
  const roster=[
    auto([1,2,3,5,6,7],{from:1140,rates:vegRates}), // Alan: early and multi-skilled
    auto([1,3],{from:1140,until:1620,rates:vegRates}), // Michael
    auto([7]), // another trained prep worker
    worker(1,[5]),worker(1,[5]),worker(2,[5])
  ];
  const config=cfg(roster,[0,900,60,2000,0,20,100,90],{vegRate:228.7});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(plan.homes[0],4);
  assert.equal(segment(plan,0,'Veg').start,1140);
  assert.equal(segment(plan,0,'Veg').end,1320);
  assert.equal(segment(plan,0,'BTO').start,1320);
  assert.equal(segment(plan,0,'BTO').end,1420);
  assert.equal(segment(plan,2,'Bude Link').start,1320);
  assert.ok(plan.finish[3]<1543); // earlier than the reported 01:43 estimate
  checkInvariants(config,plan);
});

test('manual BTO and Bude reservations permit trained early Veg help, but no untrained work',()=>{
  const roster=[worker(6,[3],{from:1140}),worker(7,[3],{from:1140}),worker(3,[],{from:1140})];
  const config=cfg(roster,[0,0,0,900,0,0,100,90]);
  const plan=best(config);
  for(const [i,job,duration] of [[0,'BTO',100],[1,'Bude Link',90]]) {
    assert.equal(segment(plan,i,'Veg').start,1140);
    assert.equal(segment(plan,i,'Veg').end,1320);
    assert.equal(segment(plan,i,job).start,1320);
    assert.equal(segment(plan,i,job).end,1320+duration);
  }
  checkInvariants(config,plan);
  const untrained=cfg([worker(6,[],{from:1140}),worker(3,[],{from:1140})],[0,0,0,200,0,0,100,0]);
  const untrainedPlan=best(untrained);
  assert.ok(!segment(untrainedPlan,0,'Veg'));
  assert.equal(segment(untrainedPlan,0,'BTO').start,1320);
  checkInvariants(untrained,untrainedPlan);
});

test('early Veg can finish before prep, including when recalculating a shift',()=>{
  const config=cfg([worker(6,[3],{from:1140}),worker(3,[],{from:1140})],[0,0,0,30,0,0,100,0],{now:1260});
  const plan=best(config);
  assert.equal(segment(plan,0,'Veg').start,1260);
  assert.equal(plan.finish[3],1275);
  assert.equal(segment(plan,0,'BTO').start,1320);
  checkInvariants(config,plan);
});

test('highest-ranked available supervisor prints at 22:00 and completes 30 minutes before loading',()=>{
  const roster=[
    worker(1,[5],{name:'Michael Sleep'}),
    worker(1,[5],{name:'Roan Dallas'}),
    worker(1,[5],{name:'Alan Walker'}),
    worker(1,[5],{name:'Symon Curran'}),
    worker(0,[4,5]),worker(0,[4,5])
  ];
  const config=cfg(roster,[180,600,0,0,30,30,0,0],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  const print=segment(plan,3,'Route printing'),office=segment(plan,3,'Computer work');
  assert.equal(print.start,1320);assert.equal(print.end,1335);
  assert.equal(office.end-office.start,30);
  assert.ok(office.end<=plan.firstLoad);
  assert.ok(plan.finish[0]>=1335);
  for(const i of [0,1,2])assert.ok(!segment(plan,i,'Route printing')&&!segment(plan,i,'Computer work'));
  checkInvariants(config,plan);
});

test('falls back down the supervisor ranking when the highest ranked is not available at 22:00',()=>{
  const roster=[worker(1,[5],{name:'Symon Curran',from:1350}),worker(1,[5],{name:'Alan Walker'}),worker(1,[5],{name:'Roan Dallas'}),worker(0,[4]),worker(0,[4])];
  const config=cfg(roster,[180,300,0,0,10,10,0,0],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.equal(segment(plan,1,'Route printing').start,1320);
  assert.ok(!segment(plan,0,'Route printing'));
  assert.equal(segment(plan,0,'Computer work').end-segment(plan,0,'Computer work').start,30);
  assert.ok(plan.firstLoad>=segment(plan,0,'Computer work').end);
  checkInvariants(config,plan);
});

test('computer work gates a planned loading start even if picking completed early',()=>{
  const roster=[worker(1,[5],{name:'Alan Walker'}),worker(1,[5]),worker(0,[4]),worker(0,[4])];
  const config=cfg(roster,[0,0,0,0,10,10,0,0],{supervision:{officeRequired:true},afterPicking:false,loading:1340});
  const plan=best(config);
  assert.equal(segment(plan,0,'Route printing').end,1335);
  assert.equal(segment(plan,0,'Computer work').start,1335);
  assert.equal(plan.firstLoad,1365);
  checkInvariants(config,plan);
});

test('ongoing shift does not repeat completed computer duties',()=>{
  const config=cfg([worker(1,[5],{name:'Alan Walker'}),worker(1,[5])],[0,100,0,0,0,10,0,0],{now:1500,supervision:{officeRequired:false}});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(plan.duties.length,0);
  checkInvariants(config,plan);
});

test('missing supervisor is reported rather than silently omitting route printing',()=>{
  const config=cfg([worker(1,[5]),worker(1,[5])],[0,100,0,0,0,10,0,0],{supervision:{officeRequired:true}});
  assert.throws(()=>simulate(config,0),/No ranked supervisor available/);
});

test('early Veg workers stay together when the 22:00 arrivals can cover BTO and Bude Link',()=>{
  const roster=[
    worker(-1,[3,6,7,1,5],{from:1140}),
    worker(-1,[3,6,7,1,5],{from:1140}),
    worker(-1,[3,6,7,1,5]),
    worker(-1,[3,6,7,1,5]),
    worker(1,[5]),worker(1,[5])
  ];
  const config=cfg(roster,[0,500,0,600,0,20,100,90]);
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(plan.vegInterruptions,0);
  for(const i of [0,1]){
    assert.equal(plan.homes[i],3);
    assert.equal(segment(plan,i,'Veg').start,1140);
    assert.equal(segment(plan,i,'Veg').end,plan.finish[3]);
  }
  for(const job of ['BTO','Bude Link']){
    const workerIndex=[2,3].find(i=>segment(plan,i,job));
    assert.ok(workerIndex!==undefined);
    assert.equal(segment(plan,workerIndex,job).start,1320);
  }
  checkInvariants(config,plan);
});

test('a mandatory prep reservation can still pull a Veg-trained worker away when no one else is available at 22:00',()=>{
  const roster=[worker(-1,[3,6],{from:1140}),worker(-1,[3],{from:1140}),worker(6,[],{from:1410,homeIndex:-1,lockIndex:-1})];
  const config=cfg(roster,[0,0,0,900,0,0,100,0]);
  const plan=best(config);
  assert.equal(segment(plan,0,'Veg').start,1140);
  assert.equal(segment(plan,0,'BTO').start,1320);
  assert.ok(Number.isFinite(plan.completion));
  checkInvariants(config,plan);
});

test('mandatory computer duties interrupt a Veg supervisor but do not count as a Veg transfer',()=>{
  const roster=[worker(3,[1,5],{name:'Alan Walker',from:1140}),worker(3,[1,5],{from:1140}),worker(0,[4,5]),worker(0,[4,5]),worker(1,[5])];
  const config=cfg(roster,[180,120,0,850,10,10,0,0],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.equal(segment(plan,0,'Route printing').start,1320);
  assert.ok(segment(plan,0,'Computer work'));
  assert.ok(plan.segments[0].filter(s=>s.job==='Veg').length>=2);
  assert.equal(plan.vegInterruptions,0);
  assert.ok(Number.isFinite(plan.completion));
  checkInvariants(config,plan);
});

test('early Veg supervisor prints then starts BTO, while the remaining Veg team stays put',()=>{
  const roster=[
    worker(-1,[3,6,1,5],{name:'Alan Walker',from:1140}),
    worker(-1,[3,6,7,1,5],{from:1140}),
    worker(-1,[7]),worker(1,[5]),worker(1,[5])
  ];
  const config=cfg(roster,[0,800,0,750,0,20,100,90],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Veg').start,1140);
  assert.equal(segment(plan,0,'Veg').end,1320);
  assert.equal(segment(plan,0,'Route printing').end,1335);
  assert.equal(segment(plan,0,'BTO').start,1335);
  assert.ok(!plan.segments[0].some(s=>s.job==='Veg'&&s.start>=1335));
  assert.equal(plan.segments[1].filter(s=>s.job==='Veg').at(-1).end,plan.finish[3]);
  assert.equal(plan.vegReturns,0);
  assert.equal(plan.vegInterruptions,0);
  checkInvariants(config,plan);
});

test('printer without prep skills can help Veg beforehand then move to Ambient picking',()=>{
  const roster=[
    worker(-1,[3,1,5],{name:'Alan Walker',from:1140}),
    worker(3,[1,5],{from:1140}),
    worker(1,[5])
  ];
  const config=cfg(roster,[0,600,0,700,0,15,0,0],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Veg').start,1140);
  assert.equal(segment(plan,0,'Veg').end,1320);
  assert.equal(segment(plan,0,'Ambient').start,1335);
  assert.ok(!plan.segments[0].some(s=>s.job==='Veg'&&s.start>=1335));
  assert.ok(!segment(plan,0,'BTO'));
  assert.equal(plan.vegReturns,0);
  checkInvariants(config,plan);
});

test('when only the printer is trained for Veg the planner can return them to avoid unfinished work',()=>{
  const config=cfg([
    worker(-1,[3,7],{name:'Alan Walker',from:1140}),
    worker(1,[5]),worker(1,[5])
  ],[0,120,0,250,0,10,0,90],{supervision:{officeRequired:true}});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Route printing').start,1320);
  assert.ok(plan.segments[0].some(s=>s.job==='Veg'&&s.start>=1335));
  assert.equal(plan.vegReturns,1);
  checkInvariants(config,plan);
});

test('Ambient loading throughput grows to seven and stays identical with eight or twelve workers',()=>{
  const forecast=n=>{
    const config=cfg(Array.from({length:n},()=>worker(5,[])),[0,0,0,0,0,70,0,0],
      {now:1400,min:[1,4],max:[8,7]});
    const plan=best(config);
    assert.ok(Number.isFinite(plan.completion));
    for(const [i,w] of config.roster.entries()) {
      assert.equal(segment(plan,i,'Ambient loading').start,1400);
      assert.equal(segment(plan,i,'Ambient loading').end,plan.finish[5]);
    }
    checkInvariants(config,plan);
    return plan.finish[5];
  };
  const four=forecast(4),seven=forecast(7),eight=forecast(8),twelve=forecast(12);
  assert.ok(seven<four);
  assert.equal(seven,1420);
  assert.equal(eight,seven);
  assert.equal(twelve,seven);
});

test('final Ambient crew expands beyond its interim limit when all other work is finished',()=>{
  const roster=[
    ...Array.from({length:8},()=>worker(5,[])),
    worker(0,[4,5]),worker(0,[4,5]),worker(3,[5]),worker(6,[5])
  ];
  const config=cfg(roster,[30,0,0,60,30,100,40,0],{min:[2,4],max:[8,7]});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  const release=Math.max(...plan.finish.filter((_,j)=>j!==5));
  assert.ok(plan.finish[5]>release);
  for(let i=0;i<roster.length;i++) {
    assert.ok(plan.segments[i].some(s=>s.job==='Ambient loading'&&s.start<=release&&s.end>release));
  }
  checkInvariants(config,plan);
});

test('all-staff Ambient loading still excludes untrained workers and explicit standby',()=>{
  const roster=[
    ...Array.from({length:8},()=>worker(5,[])),
    worker(3,[]),worker(6,[5],{next:'standby'})
  ];
  const config=cfg(roster,[0,0,0,20,0,60,15,0],{min:[1,4],max:[8,7]});
  const plan=best(config);
  assert.ok(!segment(plan,8,'Ambient loading'));
  assert.ok(!segment(plan,9,'Ambient loading'));
  assert.ok(Number.isFinite(plan.completion));
  checkInvariants(config,plan);
});

test('Freezer, Ambient and Chiller are all allocated a trained picker at 22:15',()=>{
  const roster=[
    worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5]),
    worker(-1,[1,2,5],{from:1320}),
    worker(-1,[2],{from:1380,rates:[60,60,240,60,30,30,60,60]})
  ];
  const config=cfg(roster,[180,300,90,0,20,20,0,0]);
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.ok(plan.firstPicking.every(t=>t===1335));
  assert.equal(segment(plan,4,'Chiller').start,1335);
  checkInvariants(config,plan);
});

test('the planner reports a later Chiller start if its only trained picker is not available at 22:15',()=>{
  const roster=[worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5]),worker(2,[5],{from:1360})];
  const config=cfg(roster,[120,180,90,0,20,20,0,0]);
  const plan=best(config);
  assert.equal(plan.firstPicking[0],1335);
  assert.equal(plan.firstPicking[1],1335);
  assert.equal(plan.firstPicking[2],1360);
  checkInvariants(config,plan);
});

test('all three picking stores follow a changed main start time after printing',()=>{
  const roster=[worker(0,[4,5]),worker(0,[4,5]),worker(1,[5],{name:'Alan Walker'}),worker(1,[5]),worker(2,[5])];
  const config=cfg(roster,[120,180,90,0,20,20,0,0],{start:1350,supervision:{officeRequired:true}});
  const plan=best(config);
  assert.ok(plan.firstPicking.every(t=>t===1350));
  checkInvariants(config,plan);
});

function withStandingRules(config) {
  const standing=applyStandingRules(config);
  return {...config,roster:standing.roster,standingRules:true,standingLeader:standing.leader};
}

test('Symon is reserved for Bude Link and both computer duties when present; Mike remains in Veg',()=>{
  const roster=[
    worker(-1,[],{name:'Symon Curran',from:1200}),
    worker(-1,[3,1,5,7],{name:'Alan Walker',from:1140}),
    worker(-1,[1,5],{name:'Michael Sleep',raw:'Mike',from:1140}),
    worker(-1,[6,1,5,0,4]),worker(1,[5]),worker(1,[5]),
    worker(0,[4,5]),worker(0,[4,5]),worker(2,[5])
  ];
  const config=withStandingRules(cfg(roster,[180,600,90,700,20,20,100,90],{supervision:{officeRequired:true}}));
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Route printing').start,1320);
  assert.equal(segment(plan,0,'Bude Link').start,1335);
  assert.ok(segment(plan,0,'Computer work'));
  assert.ok(!segment(plan,1,'Bude Link'));
  assert.equal(segment(plan,2,'Veg').start,1140);
  assert.equal(plan.segments[2].filter(s=>s.job==='Veg').at(-1).end,plan.finish[3]);
  assert.ok(!plan.segments[2].some(s=>labels.includes(s.job)&&s.job!=='Veg'&&s.start<plan.finish[3]));
  assert.equal(segment(plan,3,'Ambient').start,plan.finish[6]);
  assert.ok(!segment(plan,3,'Freezer'));
  checkInvariants(config,plan);
});

test('when Symon is off, Alan picks Veg until 22:00 then prints, covers Bude Link and computer work',()=>{
  const roster=[
    worker(-1,[],{name:'Alan Walker',from:1140}),
    worker(-1,[1,5],{raw:'Mike',from:1140}),
    worker(-1,[6,1,5]),worker(1,[5]),worker(1,[5]),
    worker(0,[4,5]),worker(0,[4,5]),worker(2,[5])
  ];
  const config=withStandingRules(cfg(roster,[180,700,90,700,20,20,100,90],{supervision:{officeRequired:true}}));
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Veg').start,1140);
  assert.equal(segment(plan,0,'Veg').end,1320);
  assert.equal(segment(plan,0,'Route printing').end,1335);
  assert.equal(segment(plan,0,'Bude Link').start,1335);
  assert.ok(segment(plan,0,'Computer work'));
  assert.ok(!plan.segments[0].some(s=>s.job==='Veg'&&s.start>=1320));
  assert.equal(plan.segments[1].filter(s=>s.job==='Veg').at(-1).end,plan.finish[3]);
  assert.equal(segment(plan,2,'Ambient').start,plan.finish[6]);
  checkInvariants(config,plan);
});

test('BTO worker joins Ambient loading directly if Ambient picking is already complete',()=>{
  const roster=[worker(6,[1,5,0,4],{next:'Freezer',nextIndex:0}),worker(1,[5]),worker(1,[5]),worker(0,[4,5]),worker(0,[4,5])];
  const config=withStandingRules(cfg(roster,[120,10,0,0,20,100,50,0]));
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.equal(segment(plan,0,'Ambient loading').start,plan.finish[6]);
  assert.ok(!segment(plan,0,'Freezer'));
  checkInvariants(config,plan);
});

test('standing rules do not invent Ambient skills for the BTO worker',()=>{
  const config=withStandingRules(cfg([worker(6,[0,4]),worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5])],[120,100,0,0,20,20,30,0]));
  const plan=best(config);
  assert.ok(!segment(plan,0,'Freezer')&&!segment(plan,0,'Ambient')&&!segment(plan,0,'Ambient loading'));
  checkInvariants(config,plan);
});

test('both stores complete ten working minutes of prep between picking and loading',()=>{
  const roster=[worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5])];
  const config=cfg(roster,[120,90,0,0,20,20,0,0],{storePrep:[10,10]});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  for(const [k,name,workerIndex] of [[0,'Freezer',0],[1,'Ambient',2]]){
    const prep=segment(plan,workerIndex,name+' prep');
    assert.equal(prep.start,plan.finish[k]);
    assert.equal(prep.end-prep.start,10);
    assert.equal(plan.prepFinish[k],prep.end);
    assert.ok(segment(plan,workerIndex,name+' loading').start>=prep.end);
  }
  assert.ok(segment(plan,2,'Ambient loading').start>=segment(plan,0,'Freezer loading').start+1);
  checkInvariants(config,plan);
});

test('prep pauses for the break and planned loading cannot start before picking and prep finish',()=>{
  const config=cfg([worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5])],
    [30,20,0,0,10,10,0,0],{storePrep:[10,10],afterPicking:false,loading:1335,brk:1355,brkEnd:1365});
  const plan=best(config);
  assert.equal(plan.finish[0],1350);
  assert.equal(plan.prepFinish[0],1370);
  assert.equal(segment(plan,0,'Freezer loading').start,1370);
  const segments=plan.segments[0].filter(s=>s.job==='Freezer prep');
  assert.equal(segments.reduce((n,s)=>n+s.end-s.start,0),10);
  assert.ok(segments.every(s=>s.end<=1355||s.start>=1365));
  checkInvariants(config,plan);
});

test('ongoing shift can skip completed prep in one store but still prepare the other',()=>{
  const config=cfg([worker(4,[5]),worker(4,[5]),worker(5,[]),worker(5,[])],
    [0,0,0,0,20,30,0,0],{now:1420,storePrep:[0,10]});
  const plan=best(config);
  assert.equal(plan.prepFinish[0],null);
  assert.equal(segment(plan,0,'Freezer loading').start,1420);
  assert.equal(plan.prepFinish[1],1430);
  assert.equal(segment(plan,2,'Ambient loading').start,1430);
  checkInvariants(config,plan);
});

test('manual starting picker counts choose exactly three Freezer and four Ambient pickers',()=>{
  const roster=[
    ...Array.from({length:9},()=>worker(-1,[0,1,4,5])),
    worker(2,[5])
  ];
  const config=cfg(roster,[360,480,60,0,30,30,0,0],{startingCounts:[3,4],storePrep:[10,10]});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.ok(plan.matchesStartingCounts);
  assert.equal(plan.initialPicking[0],3);
  assert.equal(plan.initialPicking[1],4);
  for(const [j,n] of [[0,3],[1,4]])assert.equal(plan.segments.filter(ss=>ss.some(s=>s.job===labels[j]&&s.start<=1335&&s.end>1335)).length,n);
  checkInvariants(config,plan);
});

test('starting counts are not permanent caps: later arrivals and BTO transfers can join Ambient',()=>{
  const roster=[
    worker(0,[4,5]),worker(0,[4,5]),worker(1,[5]),worker(1,[5]),
    worker(6,[1,5]),worker(1,[5],{from:1380}),
    worker(-1,[1,5])
  ];
  const config=withStandingRules(cfg(roster,[180,500,0,0,30,30,60,0],{startingCounts:[2,2]}));
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.ok(plan.matchesStartingCounts);
  assert.equal(plan.initialPicking[0],2);
  assert.equal(plan.initialPicking[1],2);
  assert.equal(segment(plan,4,'Ambient').start,plan.finish[6]);
  assert.equal(segment(plan,5,'Ambient').start,1380);
  assert.ok(plan.segments.filter(ss=>ss.some(s=>s.job==='Ambient'&&s.start<=1380&&s.end>1380)).length>=4);
  checkInvariants(config,plan);
});

test('an impossible combination of starting counts is flagged rather than silently reduced',()=>{
  const roster=Array.from({length:5},()=>worker(-1,[0,1,4,5]));
  const config=cfg(roster,[90,100,0,0,10,10,0,0],{startingCounts:[4,4]});
  const plan=best(config);
  assert.equal(plan.matchesStartingCounts,false);
});

test('one store can use a selected count while the other is automatically allocated',()=>{
  const roster=Array.from({length:6},()=>worker(-1,[0,1,4,5]));
  const config=cfg(roster,[180,180,0,0,10,10,0,0],{startingCounts:[2,null]});
  const plan=best(config);
  assert.ok(Number.isFinite(plan.completion));
  assert.ok(plan.matchesStartingCounts);
  assert.equal(plan.initialPicking[0],2);
  assert.ok(plan.initialPicking[1]>=1);
  checkInvariants(config,plan);
});
