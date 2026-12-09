import { createHash, randomBytes } from 'node:crypto';

const retention = 30 * 86400000;
export const purgeActivity = query => query('DELETE FROM account_activity WHERE at_ms<=?', Date.now()-retention).run();
export function activity(query, actor, event, target, result) {
  return query('INSERT INTO account_activity(at_ms,user_id,username,event,target,result) VALUES(?,?,?,?,?,?)',
    Date.now(), actor.id, actor.username, event, target, result);
}

export async function authenticate(query, batch, account, correct) {
  if (!account) return null;
  const now = Date.now();
  const args = [account.password_hash];
  const valid = account.id === 'owner'
    ? 'EXISTS(SELECT 1 FROM administrator WHERE password_hash=?)'
    : 'EXISTS(SELECT 1 FROM team_users WHERE password_hash=? AND id=? AND revision=? AND enabled=1 AND deleted_at IS NULL)';
  if (account.id !== 'owner') args.push(account.id, account.revision);
  const prepare = query('INSERT OR IGNORE INTO account_access(user_id) VALUES(?)', account.id);
  if (!correct) {
    const count = 'CASE WHEN until_ms>0 THEN 1 ELSE failures+1 END';
    await batch([prepare, query(`UPDATE account_access SET failures=${count},
      until_ms=CASE WHEN (${count})>=5 THEN ? ELSE 0 END
      WHERE user_id=? AND manual=0 AND until_ms<=? AND ${valid}`, now+900000, account.id, now, ...args),
      query(`INSERT INTO account_activity(at_ms,user_id,username,event,target,result)
        SELECT ?,?,?,CASE WHEN changes()=1 AND failures=5 THEN '密碼錯誤・自動暫鎖' ELSE '登入' END,?,'失敗'
        FROM account_access WHERE user_id=?`, now, account.id, account.username, account.id, account.id)]);
    return null;
  }
  const token = randomBytes(32).toString('hex');
  const csrf = randomBytes(32).toString('hex');
  const expires = now+28800000;
  const result = await batch([prepare, query('DELETE FROM sessions WHERE expires<=?', now),
    query(`INSERT INTO sessions(token_hash,csrf,expires,user_id) SELECT ?,?,?,?
      FROM account_access WHERE user_id=? AND until_ms<=? AND manual=0 AND ${valid}`,
      createHash('sha256').update(token).digest('hex'), csrf, expires, account.id, account.id, now, ...args),
    query('UPDATE account_access SET failures=0,until_ms=0,last_login=? WHERE user_id=? AND changes()=1',now,account.id),
    query(`INSERT INTO account_activity(at_ms,user_id,username,event,target,result)
      VALUES(?,?,?,'登入',?,CASE WHEN changes()=1 THEN '成功' ELSE '失敗' END)`,
      now,account.id,account.username,account.id)]);
  return result[2].meta.changes ? { token, csrf, expires } : null;
}

export async function securityRequest({query,batch,actor,path,method,params,respond}) {
  if (!['owner','admin'].includes(actor.role)) return respond({error:'權限不足。'},403);
  if (path === '/activity' && method === 'GET') {
    const where = ['at_ms>?'];
    const args = [Date.now()-retention];
    for (const field of ['user_id','event','result']) {
      if (params.get(field)) { where.push(field+'=?'); args.push(params.get(field)); }
    }
    for (const [name, predicate] of [['from','at_ms>=?'],['to','at_ms<?'],['before','id<?']]) {
      if (params.get(name)) {
        const value = Number(params.get(name));
        if (!Number.isSafeInteger(value)) return respond({error:'篩選值無效。'},400);
        where.push(predicate);
        args.push(value);
      }
    }
    const {results} = await query('SELECT * FROM account_activity WHERE '+where.join(' AND ')+' ORDER BY id DESC LIMIT 100',...args).all();
    return respond({events:results});
  }
  const match = path.match(/^\/users\/([a-f0-9]{32})\/(lock|unlock)$/);
  if (!match || method !== 'POST') return respond({error:'找不到此操作。'},404);
  const [,id,action] = match;
  const locked = Number(action === 'lock');
  const result = await batch([query(`INSERT INTO account_access(user_id,manual)
    SELECT id,? FROM team_users WHERE id=? AND deleted_at IS NULL AND
    (?='owner' OR (role IN ('viewer','manager') AND EXISTS
    (SELECT 1 FROM team_users WHERE id=? AND role='admin' AND enabled=1 AND deleted_at IS NULL)))
    ON CONFLICT(user_id) DO UPDATE SET manual=excluded.manual,failures=0,until_ms=0`,
    locked,id,actor.role,actor.id),
    query(`INSERT INTO account_activity(at_ms,user_id,username,event,target,result)
      SELECT ?,?,?,?,?,'成功' WHERE changes()=1`,Date.now(),actor.id,actor.username,locked?'持續鎖定':'人工解鎖',id),
    query('DELETE FROM sessions WHERE user_id=? AND ?=1 AND changes()=1',id,locked)]);
  return result[0].meta.changes ? respond({ok:true}) : respond({error:'無法管理此帳號。'},403);
}

export async function recordAction(query, actor, path, method, status, value) {
  const [,area,id,sub] = path.split('/');
  const action = {GET:'查看',POST:'新增',PATCH:'更新',DELETE:'移除'}[method];
  const label = {users:'帳號',enquiries:'詢問'}[area];
  const event = {password:'變更密碼',logout:'登出'}[area] || (label && action && ((sub==='restore'?'還原':action)+label));
  if (!event) return;
  const target = id || value?.id || value?.reference || (label ? label : actor.id);
  await activity(query,actor,event,String(target),status<400?'成功':'失敗').run();
}
