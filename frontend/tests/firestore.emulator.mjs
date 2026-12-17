// Run only with the local demo-briefready emulators. Never use the production project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, limit, query, serverTimestamp, setDoc, updateDoc,
  deleteDoc, setLogLevel, orderBy, Timestamp } from 'firebase/firestore';
import { changeBrief, openBrief, deleteLibrary, listBriefs, deletionPending } from '../src/savedBriefs.ts';
import { initialState, reducer } from '../src/workspace.ts';

setLogLevel('silent');
test('verified ownership, field constraints, revision conflicts and permanent deletion lock', async t => {
  const env = await initializeTestEnvironment({projectId: 'demo-briefready',
    firestore: { host: '127.0.0.1', port: 8080, rules: readFileSync('../firestore.rules', 'utf8') }});
  t.after(() => env.cleanup());
  const uid = 'test' + Date.now();
  const user = {uid, emailVerified: true};
  const signed = (id, verified = true, auth_time = Math.floor(Date.now()/1000)) =>
    env.authenticatedContext(id, {email_verified: verified, auth_time, iat:Math.floor(Date.now()/1000)}).firestore();
  const db = signed(uid);
  const path = 'users/' + uid + '/savedBriefs';
  const ref = doc(collection(db, path));
  const valid = {schemaVersion: 2, title: 'New', snapshotJson: '{}', saveRevision: 1,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()};
  await assertSucceeds(setDoc(ref, valid));
  const expired = env.authenticatedContext(uid, {email_verified:true, exp:1, iat:0}).firestore();
  const invalid = await fetch('http://127.0.0.1:8080/v1/projects/demo-briefready/databases/(default)/documents/' + ref.path,
    {headers:{Authorization:'Bearer invalid-synthetic-test'}});
  assert.ok([400,401,403].includes(invalid.status));
  for (const client of [env.unauthenticatedContext().firestore(), signed(uid, false), signed('other'), expired]) {
    const cross = doc(client, ref.path);
    await assertFails(getDoc(cross));
    await assertFails(getDocs(query(collection(client,path), limit(10))));
    await assertFails(setDoc(doc(collection(client,path)), valid));
    await assertFails(updateDoc(cross, {title: 'forged', saveRevision: 2, updatedAt: serverTimestamp()}));
    await assertFails(deleteDoc(cross));
    await assertFails(setDoc(doc(client, 'users', uid), {deleting:true}));
  }
  await assertFails(getDocs(collection(db,path)));
  await assertFails(getDocs(query(collection(db,path),limit(11))));
  await assertSucceeds(getDocs(query(collection(db,path),orderBy('updatedAt','desc'),limit(10))));
  await assertFails(setDoc(doc(db,'users',uid),{isAdmin:true}));
  await assertFails(setDoc(doc(signed(uid,true,1),'users',uid),{deleting:true}));
  for (const invalid of [{ownerId:'other'}, {title:'a'.repeat(121)}, {title:'   '}, {title:2}, {schemaVersion:1},
    {snapshotJson:'अ'.repeat(88000)}, {snapshotJson:[]}, {saveRevision:-1}, {createdAt:Timestamp.now()},
    {updatedAt:Timestamp.now()}, {extra:true}]) {
    await assertFails(setDoc(doc(collection(db,path)),{...valid,...invalid}));
    await assertFails(updateDoc(ref,{saveRevision:2, updatedAt:serverTimestamp(),...invalid}));
  }
  await assertFails(updateDoc(ref,{title:'no increment', updatedAt:serverTimestamp()}));
  await assert.rejects(openBrief(db,user,ref.id), /validation/);
  await env.withSecurityRulesDisabled(async admin => {
    await updateDoc(doc(admin.firestore(),ref.path),{title:'   '});
  });
  assert.equal((await listBriefs(db,user)).rows[0].updated,null);
  await deleteDoc(ref);
  const session = reducer({...initialState,input:'<b>हिन्दी</b>',request:{phase:'error',requestId:'demo'}},{type:'manual'}).session;
  const save = {action:'save', title:'First',previous:null,session};
  const first = await changeBrief(db,user,save);
  const renamed = await changeBrief(db,user,{action:'rename',previous:first,title:'Second'});
  await assert.rejects(changeBrief(db,user,{...save,previous:first}), /changed/);
  await assert.rejects(changeBrief(db,user,{action:'delete',previous:first}), /changed/);
  assert.equal((await openBrief(db,user,first.id)).saved.title, 'Second');
  await changeBrief(db,user,{action:'delete',previous:renamed});
  for(let i=0;i<11;i++) await changeBrief(db,user,save);
  const page=await listBriefs(db,user);
  assert.equal(page.rows.length,10);
  assert.equal((await listBriefs(db,user,page.next)).rows.length,1);
  assert.equal(await deletionPending(db,user),false);
  await setDoc(doc(db,'users',uid),{deleting:true});
  assert.equal(await deletionPending(db,user),true);
  await assertFails(setDoc(ref,valid));
  await assertFails(deleteDoc(doc(db,'users',uid)));
  await deleteLibrary(db,user);
  await deleteLibrary(db,user);
  assert.equal((await listBriefs(db,user)).rows.length,0);
});
