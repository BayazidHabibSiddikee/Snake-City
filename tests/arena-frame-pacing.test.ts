import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advanceArenaClock,arenaInputDue,ARENA_SIM_STEP_MS,ARENA_INPUT_STALE_MS} from '../src/arena/arenaFramePacing.ts';
test('offline combat advances identically over 10s at 60, 30 and 20Hz',()=>{
  for(const hz of [60,30,20]){
    let remainder=0,steps=0;
    for(let i=0;i<hz*10;i++){
      const budget=advanceArenaClock(remainder,1000/hz);
      remainder=budget.remainderMs;steps+=budget.steps;
    }
    assert.equal(steps*ARENA_SIM_STEP_MS,10000);
  }
});
test('a suspended tab cannot trigger runaway simulation catch-up',()=>{
  assert.equal(advanceArenaClock(20,60000).steps,6);
});
test('input limiter stays below server message quota regardless of frame rate or action spam',()=>{
  for(const hz of [60,120,240]){
    let sent=-Infinity, count=0;
    for(let i=0;i<hz*10;i++){const now=i*1000/hz;if(arenaInputDue(now,sent)){sent=now;count++;}}
    assert.ok(count<=100&&count>=85, String(count));
  }
  assert.ok(ARENA_INPUT_STALE_MS>=300&&ARENA_INPUT_STALE_MS<=1000);
});
