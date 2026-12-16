import sys, struct, os, re
KEY=bytes.fromhex('8440A60F42668617AFADC3C4EE2A2580CB61AF2FB4F634A36E3C8EF806DE32AB')
# ---- AES decrypt (ECB) with fallback pure python
def get_dec():
    try:
        from Crypto.Cipher import AES
        return lambda b: AES.new(KEY, AES.MODE_ECB).decrypt(b)
    except Exception: pass
    try:
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        return lambda b: (lambda d: d.update(b)+d.finalize())(Cipher(algorithms.AES(KEY), modes.ECB()).decryptor())
    except Exception: pass
    # pure python
    def xt(a): return ((a<<1)^0x11b)&0xff if a&0x80 else a<<1
    def mul(a,b):
        r=0
        while b:
            if b&1: r^=a
            a=xt(a); b>>=1
        return r
    sbox=[0]*256; p=q=1
    while True:
        p=p^((p<<1)&0xff)^(0x1b if p&0x80 else 0)
        q^=q<<1; q^=q<<2; q^=q<<4; q&=0xff
        if q&0x80: q^=0x09
        x=q^((q<<1|q>>7)&0xff)^((q<<2|q>>6)&0xff)^((q<<3|q>>5)&0xff)^((q<<4|q>>4)&0xff)
        sbox[p]=(x^0x63)&0xff
        if p==1: break
    sbox[0]=0x63
    inv=[0]*256
    for i,v in enumerate(sbox): inv[v]=i
    nk=8; nr=14; w=[list(KEY[4*i:4*i+4]) for i in range(nk)]; rc=1
    for i in range(nk,4*(nr+1)):
        t=w[i-1][:]
        if i%nk==0:
            t=t[1:]+t[:1]; t=[sbox[x] for x in t]; t[0]^=rc; rc=xt(rc)
        elif i%nk==4: t=[sbox[x] for x in t]
        w.append([a^b for a,b in zip(w[i-nk],t)])
    rks=[sum(w[4*r:4*r+4],[]) for r in range(nr+1)]
    m9=[mul(i,9) for i in range(256)];m11=[mul(i,11) for i in range(256)];m13=[mul(i,13) for i in range(256)];m14=[mul(i,14) for i in range(256)]
    def blk(b):
        s=[x^k for x,k in zip(b,rks[nr])]
        for r in range(nr-1,-1,-1):
            # inv shift rows
            s=[s[0],s[13],s[10],s[7],s[4],s[1],s[14],s[11],s[8],s[5],s[2],s[15],s[12],s[9],s[6],s[3]]
            s=[inv[x] for x in s]
            s=[x^k for x,k in zip(s,rks[r])]
            if r:
                o=[]
                for c in range(4):
                    a0,a1,a2,a3=s[4*c:4*c+4]
                    o+= [m14[a0]^m11[a1]^m13[a2]^m9[a3], m9[a0]^m14[a1]^m11[a2]^m13[a3], m13[a0]^m9[a1]^m14[a2]^m11[a3], m11[a0]^m13[a1]^m9[a2]^m14[a3]]
                s=o
        return bytes(s)
    return lambda b: b''.join(blk(list(b[i:i+16])) for i in range(0,len(b),16))
dec=get_dec()
def rd(f,off,size):
    f.seek(off); return f.read(size)
def fstr(b,p):
    n=struct.unpack_from('<i',b,p)[0]; p+=4
    if n<0: n=-n; s=b[p:p+2*n-2].decode('utf-16le'); p+=2*n
    else: s=b[p:p+n-1].decode('latin1'); p+=n
    return s,p
def main(path,pats):
    f=open(path,'rb'); f.seek(-221,2); ft=f.read(221)
    enc=ft[16]; ver=struct.unpack_from('<I',ft,21)[0]; off,size=struct.unpack_from('<QQ',ft,25)
    print('footer enc',enc,'ver',ver,'index',off,size)
    ix=rd(f,off,size); ix=dec(ix) if enc else ix
    mp,p=fstr(ix,0); print('mount',mp)
    n=struct.unpack_from('<i',ix,p)[0]; p+=4; seed=struct.unpack_from('<Q',ix,p)[0]; p+=8
    hasph=struct.unpack_from('<i',ix,p)[0]; p+=4
    if hasph: p+=8+8+20
    hasfd=struct.unpack_from('<i',ix,p)[0]; p+=4
    fdo,fds=struct.unpack_from('<qq',ix,p); p+=16+20
    esz=struct.unpack_from('<i',ix,p)[0]; p+=4; encoded=ix[p:p+esz]
    print('entries',n,'fullDirIndex',hasfd,fdo,fds,'encodedBytes',esz)
    fd=rd(f,fdo,fds); fd=dec(fd)
    q=0; nd=struct.unpack_from('<i',fd,q)[0]; q+=4
    out=[]
    for _ in range(nd):
        d,q=fstr(fd,q); nf=struct.unpack_from('<i',fd,q)[0]; q+=4
        for _ in range(nf):
            nm,q=fstr(fd,q); eo=struct.unpack_from('<i',fd,q)[0]; q+=4
            out.append((mp+d+nm,eo))
    print('files',len(out))
    def decode(eo):
        o=eo; v=struct.unpack_from('<I',encoded,o)[0]; o+=4
        cm=(v>>23)&0x3f; e=bool(v&(1<<22)); cb=(v>>6)&0xffff
        if (v&0x3f)==0x3f: o+=4
        if v&(1<<31): offs=struct.unpack_from('<I',encoded,o)[0]; o+=4
        else: offs=struct.unpack_from('<Q',encoded,o)[0]; o+=8
        if v&(1<<30): us=struct.unpack_from('<I',encoded,o)[0]; o+=4
        else: us=struct.unpack_from('<Q',encoded,o)[0]; o+=8
        return offs,us,cm,e
    rx=[re.compile(x) for x in pats]
    for name,eo in sorted(out):
        if any(r.search(name) for r in rx):
            if eo>=0:
                offs,us,cm,e=decode(eo)
                if OUT and cm==0 and not e:
                    rel=name.replace('../../../','')
                    dst=os.path.join(OUT,*rel.split('/')); os.makedirs(os.path.dirname(dst),exist_ok=True)
                    f.seek(offs+53); data=f.read(us); open(dst,'wb').write(data)
                print(f'{us:>12} cm={cm} enc={int(e)} off={offs} {name}')
            else: print('non-encoded entry',name)
OUT=None
if __name__=='__main__':
    a=sys.argv[1:]
    if a and a[0].startswith('--out='): OUT=a[0][6:]; a=a[1:]
    main(a[0],a[1:])
