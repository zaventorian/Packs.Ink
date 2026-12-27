// The two descriptor-matching loops, assembled by hand so the repo needs no
// WebAssembly toolchain.
//
//   node scripts/scanner/art_kernel.mjs --write    rebuild both into their workers
//
// 1. KERNEL in scanner-art-worker.js, the catalog search:
//
// m(desc, angle, n, qdesc, qindex, lo, hi, out, max): for each of n catalog features,
// scan query features lo[angle]..hi[angle] and store in out[i] (i16) the qindex of the
// one with the fewest differing bits of 128, or -1 when none is under max. Every
// argument but n and max is an address in the shared memory. In plain JS:
//
//   for (i < n) { best = max; b = -1;
//     for (k = lo[angle[i]]; k < hi[angle[i]]; k++) {
//       d = bits(desc[i] ^ qdesc[k]); if (d < best) { best = d; b = k; } }
//     out[i] = b < 0 ? -1 : qindex[b]; }
//
// 2. KNN_KERNEL in scanner-worker.js, the geometry check's matcher (what OpenCV's
//    BFMatcher.knnMatch(k = 2) answers, about ten times sooner):
//
// m(q, nq, r, nr, out): for each of nq 32-byte descriptors, the nearest and second
// nearest of the nr at r, as three i32: index, distance, second distance.
//
// scripts/test_scanner_art.mjs runs both against plain JS and pins the workers' copies.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const uleb=(n)=>{const o=[];do{let b=n&127;n>>>=7;if(n)b|=128;o.push(b)}while(n);return o};
const sleb=(n)=>{const o=[];for(;;){const b=n&127;n>>=7;if((n===0&&!(b&64))||(n===-1&&(b&64))){o.push(b);return o}o.push(b|128)}};
const sleb64=(n)=>{const o=[];for(;;){const b=Number(n&127n);n>>=7n;if((n===0n&&!(b&64))||(n===-1n&&(b&64))){o.push(b);return o}o.push(b|128)}};
const vec=(a)=>[...uleb(a.length),...a.flat()], sec=(id,b)=>[id,...uleb(b.length),...b], str=(s)=>[...uleb(s.length),...Buffer.from(s)];
const I32=0x7f,I64=0x7e,V=0x7b;
const g=(i)=>[0x20,...uleb(i)],s=(i)=>[0x21,...uleb(i)],t=(i)=>[0x22,...uleb(i)],c=(n)=>[0x41,...sleb(n)];
const add=0x6a,sub=0x6b,shl=0x74,lt_u=0x49,ge_u=0x4f,lt_s=0x48;
const l32=(o=0)=>[0x28,2,...uleb(o)],l8u=[0x2d,0,0],l16s=[0x2e,1,0],st16=[0x3b,1,0];
const simd=(n)=>[0xfd,...uleb(n)],vload=[...simd(0),0,0],vload16=[...simd(0),0,16],st32=(o)=>[0x36,2,...uleb(o)],vxor=simd(0x51),vpop=simd(0x62),ext64=(l)=>[...simd(0x1d),l];
// ---- 1. the catalog search
// params: 0 rd 1 ra 2 n 3 qd 4 qi 5 lo 6 hi 7 out 8 maxd | locals i32: 9 k 10 e 11 best 12 b 13 d 14 a ; i64 15 x ; v128 16 R 17 T
const searchBody=[
 // if n==0 return
 ...g(2),0x45,0x04,0x40,0x0f,0x0b,
 0x03,0x40, // loop r
  ...g(1),...l8u,...c(2),shl,...t(14),...g(5),add,...l32(),...s(9),
  ...g(14),...g(6),add,...l32(),...s(10),
  ...g(8),...s(11),...c(-1),...s(12),
  ...g(0),...vload,...s(16),
  ...g(9),...g(10),lt_u,0x04,0x40, // if k<e
   // turn k,e into byte pointers
   ...g(3),...g(9),...c(4),shl,add,...s(9),
   ...g(3),...g(10),...c(4),shl,add,...s(10),
   0x03,0x40, // loop k
    ...g(9),...vload,...g(16),...vxor,...vpop,...t(17),...ext64(0),...g(17),...ext64(1),0x7c, // i64.add
    0x42,...sleb64(0x0101010101010101n),0x7e, 0x42,...sleb64(56n),0x88,0xa7,...t(13), // mul, shr_u, wrap
    ...g(11),lt_u,0x04,0x40,...g(13),...s(11),...g(9),...s(12),0x0b,
    ...g(9),...c(16),add,...t(9),...g(10),lt_u,0x0d,0,
   0x0b,
  0x0b,
  ...g(7),
   ...g(12),...c(-1),0x46,0x04,I32,...c(-1),0x05,...g(4),...g(12),...g(3),sub,...c(3),0x76,add,...l16s,0x0b,
  ...st16,
  ...g(0),...c(16),add,...s(0),...g(1),...c(1),add,...s(1),...g(7),...c(2),add,...s(7),
  ...g(2),...c(1),sub,...t(2),0x0d,0,
 0x0b,0x0b];

// ---- 2. the two nearest
// params: 0 q 1 nq 2 r 3 nr 4 out | locals i32: 5 p 6 end 7 best 8 second 9 at 10 d ; v128 11 12 the query, 13
const knnBody=[
 ...g(1),0x45,...g(3),0x45,0x72,0x04,0x40,0x0f,0x0b,
 ...g(2),...g(3),...c(5),shl,add,...s(6),
 0x03,0x40, // each query descriptor
  ...g(0),...vload,...s(11),...g(0),...vload16,...s(12),
  ...g(2),...s(5),...c(257),...t(7),...s(8),...c(0),...s(9),
  0x03,0x40, // each reference descriptor
   ...g(5),...vload,...g(11),...vxor,...vpop,...g(5),...vload16,...g(12),...vxor,...vpop,...simd(0x6e), // i8x16.add
   ...simd(0x7d),...t(13),...ext64(0),...g(13),...ext64(1),0x7c, // pairs to u16, then the two halves
   0x42,...sleb64(0x0001000100010001n),0x7e,0x42,...sleb64(48n),0x88,0xa7,...t(10),
   ...g(7),lt_u,0x04,0x40,
    ...g(7),...s(8),...g(10),...s(7),...g(5),...s(9),
   0x05,
    ...g(10),...g(8),lt_u,0x04,0x40,...g(10),...s(8),0x0b,
   0x0b,
   ...g(5),...c(32),add,...t(5),...g(6),lt_u,0x0d,0,
  0x0b,
  ...g(4),...g(9),...g(2),sub,...c(5),0x76,...st32(0),
  ...g(4),...g(7),...st32(4),...g(4),...g(8),...st32(8),
  ...g(4),...c(12),add,...s(4),...g(0),...c(32),add,...s(0),
  ...g(1),...c(1),sub,...t(1),0x0d,0,
 0x0b,0x0b];

// one function "m" over imported memory e.m
const moduleOf=(params,locals,body)=>{
 const fn=[...vec(locals),...body];
 return Uint8Array.from([0,0x61,0x73,0x6d,1,0,0,0,
  ...sec(1,vec([[0x60,...vec(Array(params).fill([I32])),0]])),
  ...sec(2,vec([[...str("e"),...str("m"),2,0,1]])),
  ...sec(3,vec([[0]])),...sec(7,vec([[...str("m"),0,0]])),...sec(10,vec([[...uleb(fn.length),...fn]]))]);
};
export const searchKernel = moduleOf(9, [[6,I32],[1,I64],[2,V]], searchBody);
export const knnKernel = moduleOf(5, [[6,I32],[3,V]], knnBody);
export const base64 = (k) => Buffer.from(k).toString("base64");

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--write")) {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  for (const [file, name, k] of [["scanner-art-worker.js", "KERNEL", searchKernel], ["scanner-worker.js", "KNN_KERNEL", knnKernel]]) {
    const f = path.join(repo, file), re = new RegExp(`const ${name} = "[^"]*";`), src = fs.readFileSync(f, "utf8");
    if (!re.test(src)) throw new Error(`no ${name} in ${file}`);
    fs.writeFileSync(f, src.replace(re, `const ${name} = "${base64(k)}";`));
    console.log(`wrote ${k.length} bytes into ${file}`);
  }
}
