import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {sqliteTeam,findAccount} from '../backend/team-access.mjs';
import {authenticate,securityRequest,purgeActivity} from '../backend/account-activity.mjs';

test('account locks, session revocation and 30-day activity retention', async () => {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_inquiries','0002_team_users','0003_team_management','0004_account_activity'])
    db.exec(readFileSync(new URL('../cloudflare/migrations/'+file+'.sql',import.meta.url),'utf8'));
  const {query,batch} = sqliteTeam(db);
  const id='a'.repeat(32);
  db.prepare("INSERT INTO team_users(id,username,salt,password_hash,role) VALUES(?,'tester','salt','hash','viewer')").run(id);
  const account=await findAccount(query,'tester');
  const login=good=>authenticate(query,batch,account,good);
  const state=()=>db.prepare('SELECT * FROM account_access WHERE user_id=?').get(id);
  const manage=(action,role='owner')=>securityRequest({query,batch,actor:{id:'owner',username:'owner',role},
    path:'/users/'+id+'/'+action,method:'POST',respond:(body,status=200)=>status});
  for(let i=0;i<4;i++) await login(false);
  assert.ok(await login(true));
  assert.equal(state().failures,0);
  for(let i=0;i<5;i++) await login(false);
  const deadline=state().until_ms;
  assert.ok(deadline>Date.now());
  assert.equal(await login(true),null);
  await login(false);
  assert.equal(state().until_ms,deadline);
  db.prepare('UPDATE account_access SET until_ms=?').run(Date.now()-1);
  assert.ok(await login(true));
  assert.equal(await manage('lock','viewer'),403);
  assert.equal(await manage('lock'),200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n,0);
  assert.equal(await login(true),null);
  assert.equal(await manage('unlock'),200);
  assert.ok(await login(true));
  db.prepare("UPDATE account_activity SET at_ms=0 WHERE event='人工解鎖'").run();
  await purgeActivity(query);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_activity WHERE at_ms=0').get().n,0);
  assert.ok(db.prepare("SELECT id FROM account_activity WHERE event='持續鎖定'").get());
  db.close();
});
