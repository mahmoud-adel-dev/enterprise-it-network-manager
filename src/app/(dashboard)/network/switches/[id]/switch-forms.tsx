'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { switchAction, queryInterfaces } from './actions';
import type { ReactNode, FormEvent } from 'react';
import type { LivePort } from '@/server/services/cisco-restconf';
export function ActionForm({id,children}:{id:string;children:ReactNode}){
  const [pending,start]=useTransition();const [message,setMessage]=useState('');const router=useRouter();
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=new FormData(e.currentTarget);const element=e.currentTarget;start(async()=>{try{const result=await switchAction(id,form);setMessage(result.message);if(result.ok){element.reset();router.refresh();}}catch{setMessage('Request failed. Check server configuration and permissions.');}});}
  return <form onSubmit={submit} className="space-y-3"><fieldset disabled={pending} className="space-y-3">{children}</fieldset>{pending&&<p role="status">Working…</p>}{message&&<p role="status" className="text-sm">{message}</p>}</form>;
}
export function LiveInterfaces({id}:{id:string}){
  const [pending,start]=useTransition();const [message,setMessage]=useState('');const [ports,setPorts]=useState<LivePort[]>([]);
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=new FormData(e.currentTarget);e.currentTarget.reset();setPorts([]);start(async()=>{try{const result=await queryInterfaces(id,form);setMessage(result.message);setPorts(result.ports);}catch{setMessage('RESTCONF request failed.');}});}
  return <section className="border rounded-xl p-4 space-y-3"><h2 className="font-bold">Live interface query (IOS XE RESTCONF)</h2><p className="text-sm">Uses a read-only account over verified HTTPS. Password is not saved. A Web Management page alone does not imply RESTCONF support.</p><form onSubmit={submit} autoComplete="off" className="space-y-2"><fieldset disabled={pending} className="flex flex-wrap gap-2"><input className="border rounded p-2" name="username" placeholder="Read-only username" required maxLength={128}/><input className="border rounded p-2" name="password" type="password" placeholder="Password" autoComplete="off" required maxLength={512}/><button className="border rounded px-3 py-2">{pending?'Reading…':'Read interfaces'}</button></fieldset></form>{message&&<p role="status">{message}</p>}{ports.length>0&&<div className="overflow-auto"><table className="w-full text-sm"><thead><tr><th>Name</th><th>Description</th><th>Admin enabled</th><th>Reported operational status</th></tr></thead><tbody>{ports.map((p,i)=><tr key={i} className="border-t"><td>{p.name}</td><td>{p.description||'Unknown'}</td><td>{p.enabled===null?'Unknown':String(p.enabled)}</td><td>{p.status||'Unknown'}</td></tr>)}</tbody></table></div>}</section>;
}
