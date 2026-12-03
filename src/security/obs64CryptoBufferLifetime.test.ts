import { expect,test } from 'bun:test';
import { deriveKeyEncryptionKey,generateDataEncryptionKey,wrapDataEncryptionKey,unwrapDataEncryptionKey,encryptJsonRecord,decryptJsonRecord } from './cryptoPrimitives';
function bytes(b:BufferSource):Uint8Array {return ArrayBuffer.isView(b)?new Uint8Array(b.buffer,b.byteOffset,b.byteLength):new Uint8Array(b);}
function cleared(b:Uint8Array){return b.length>0&&b.every(x=>x===0);}
// Retain only synthetic JS buffers at the WebCrypto call boundary. No claim about runtime/OS memory.
test('OBS-64 clears owned password, key and record buffers after successful crypto calls',async()=>{
  const s=crypto.subtle, originalImport=s.importKey, originalEncrypt=s.encrypt, originalDecrypt=s.decrypt;
  const captured:Uint8Array[]=[];
  try {
    s.importKey=(async function(this:SubtleCrypto,...args:any[]){if(args[0]==='raw')captured.push(bytes(args[1]));return (originalImport as any).apply(this,args);}) as typeof s.importKey;
    s.encrypt=(async function(this:SubtleCrypto,...args:any[]){captured.push(bytes(args[2]));return (originalEncrypt as any).apply(this,args);}) as typeof s.encrypt;
    s.decrypt=(async function(this:SubtleCrypto,...args:any[]){const result=await (originalDecrypt as any).apply(this,args);captured.push(bytes(result));return result;}) as typeof s.decrypt;
    const kek=await deriveKeyEncryptionKey('synthetic-password',new Uint8Array(16));const dek=await generateDataEncryptionKey();const wrapped=await wrapDataEncryptionKey(dek,kek);const restored=await unwrapDataEncryptionKey(wrapped.wrappedKey,wrapped.iv,kek);const record=await encryptJsonRecord('synthetic',1,{fixture:'content'},restored);expect(await decryptJsonRecord(record,restored)).toEqual({fixture:'content'});
    expect(captured.length).toBe(6);expect(captured.every(cleared)).toBe(true);
  } finally {s.importKey=originalImport;s.encrypt=originalEncrypt;s.decrypt=originalDecrypt;}
});
test('OBS-64 clears plaintext/key input even when WebCrypto rejects',async()=>{
  const s=crypto.subtle, original=s.encrypt;const dek=await generateDataEncryptionKey();const kek=await deriveKeyEncryptionKey('synthetic-password',new Uint8Array(16));const captured:Uint8Array[]=[];
  try {s.encrypt=(async (...args:any[])=>{captured.push(bytes(args[2]));throw Error('synthetic rejection');}) as typeof s.encrypt;
    await expect(encryptJsonRecord('synthetic',1,{fixture:true},dek)).rejects.toThrow('synthetic rejection');await expect(wrapDataEncryptionKey(dek,kek)).rejects.toThrow('synthetic rejection');expect(captured.length).toBe(2);expect(captured.every(cleared)).toBe(true);
  } finally {s.encrypt=original;}
});
test('OBS-64 clears owned decrypted plaintext even if JSON decoding fails',async()=>{
 const s=crypto.subtle, original=s.decrypt;const dek=await generateDataEncryptionKey();const record=await encryptJsonRecord('synthetic',1,{fixture:true},dek);const malformed=new TextEncoder().encode('not-json');
 try {s.decrypt=(async()=>malformed.buffer) as typeof s.decrypt;await expect(decryptJsonRecord(record,dek)).rejects.toThrow();expect(cleared(malformed)).toBe(true);} finally {s.decrypt=original;}
});
test('OBS-64 clears password and unwrapped key buffers on import failure',async()=>{
 const s=crypto.subtle, original=s.importKey;const kek=await deriveKeyEncryptionKey('synthetic-password',new Uint8Array(16));const dek=await generateDataEncryptionKey();const wrapped=await wrapDataEncryptionKey(dek,kek);const captured:Uint8Array[]=[];
 try {s.importKey=(async (...args:any[])=>{captured.push(bytes(args[1]));throw Error('synthetic import failure');}) as typeof s.importKey;await expect(deriveKeyEncryptionKey('fixture',new Uint8Array(16))).rejects.toThrow('synthetic import failure');await expect(unwrapDataEncryptionKey(wrapped.wrappedKey,wrapped.iv,kek)).rejects.toThrow('synthetic import failure');expect(captured.length).toBe(2);expect(captured.every(cleared)).toBe(true);} finally {s.importKey=original;}
});
