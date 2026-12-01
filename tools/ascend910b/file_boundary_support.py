"""Exact function extracts from the independently reviewed v3 diagnostic.
No fixed diagnostic paths or workload entrypoint are reused.
"""
import ctypes, hashlib, json, os, signal, stat, sys, time
from pathlib import Path, PurePosixPath
KINDS=("mnt","pid","net","ipc","uts","user")
CAPS=("CapInh","CapPrm","CapEff","CapBnd","CapAmb")
s=sys.modules[__name__]


def require_trusted_directory_chain(directory):
    """Validate root first, then each child; no writable/sticky ancestor exception.

    This ordinary-path strategy trusts root/privileged administrators not to
    rename mounts/directories concurrently. It excludes unprivileged ancestor
    replacement; it is not a defense against a hostile privileged process.
    """
    directory = PurePosixPath(directory)
    if not directory.is_absolute() or ".." in directory.parts:
        raise ValueError("trusted directory chain must be absolute and canonical")
    observed = []
    for ancestor in (*reversed(directory.parents), directory):
        name = str(ancestor)
        meta = os.lstat(name)  # Do not follow the next component's symlink.
        if not stat.S_ISDIR(meta.st_mode):
            raise ValueError("symlink/non-directory ancestor refused: " + name)
        if meta.st_uid != 0 or stat.S_IMODE(meta.st_mode) & 0o022:
            raise ValueError("untrusted ancestor (requires UID 0 and no group/other write): " + name)
        observed.append({"path": name, "device": meta.st_dev, "inode": meta.st_ino,
                         "uid": meta.st_uid, "gid": meta.st_gid,
                         "mode": oct(stat.S_IMODE(meta.st_mode))})
    return observed

def decode_mount_path(value):
    for code,char in (("\\040"," "),("\\011","\t"),("\\012","\n"),("\\134","\\")):
        value=value.replace(code,char)
    return value

def mount_records(raw):
    rows=[]
    for line in raw.splitlines():
        left,sep,right=line.partition(" - ");a=left.split();b=right.split()
        if not sep or len(a)<6 or len(b)<3:raise ValueError("Malformed mountinfo")
        rows.append(dict(mountId=int(a[0]),parentId=int(a[1]),device=a[2],
            root=decode_mount_path(a[3]),mountPoint=decode_mount_path(a[4]),flags=a[5].split(","),
            filesystem=b[0],source=decode_mount_path(b[1]),superFlags=b[2].split(",")))
    return rows

def covering_mount(raw,parent):
    matches=[v for v in mount_records(raw) if parent==v["mountPoint"] or parent.startswith(v["mountPoint"].rstrip("/")+"/")]
    if not matches:raise ValueError("No covering mount for approved parent")
    length=max(len(v["mountPoint"]) for v in matches)
    selected=[v for v in matches if len(v["mountPoint"])==length]
    if len(selected)!=1:raise ValueError("Ambiguous covering mount; no guessed origin")
    return selected[0]

def tool_identity(path):
    real=Path(path).resolve(strict=True); s=real.lstat()
    require_trusted_directory_chain(str(real.parent))
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o6022:
        raise ValueError("Executable ownership/mode unsafe: "+path)
    try:
        caps=os.getxattr(real,"security.capability")
        if caps: raise ValueError("File capability refused: "+path)
    except OSError as e:
        if e.errno!=61: raise ValueError("Cannot prove file capability absence: "+path+" errno="+str(e.errno))
    return dict(path=path,realPath=str(real),device=s.st_dev,inode=s.st_ino,
                uid=s.st_uid,gid=s.st_gid,mode=oct(stat.S_IMODE(s.st_mode)),
                sha256=hashlib.sha256(real.read_bytes()).hexdigest(),fileCapabilitiesAbsent=True)

def process_identity(pid):
    raw=Path('/proc',str(pid),'stat').read_text(); tail=raw[raw.rfind(')')+2:].split()
    return dict(pid=pid,bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),startTicks=tail[19],pgid=int(tail[2]),state=tail[0],ppid=int(tail[1]))

def same_process(expected):
    try:
        actual=process_identity(expected['pid'])
        return all(actual[k]==expected[k] for k in ('pid','bootId','startTicks','pgid'))
    except (OSError,ValueError): return False

def snapshot():
    s={}
    for line in Path("/proc/self/status").read_text().splitlines():
        k,sep,v=line.partition(":")
        if sep and k in ("Uid","Gid","Groups",*CAPS,"NoNewPrivs","Seccomp"):s[k]=v.strip()
    return dict(status=s,namespaces={k:os.readlink("/proc/self/ns/"+k) for k in KINDS},
                mountDigest=hashlib.sha256(Path("/proc/self/mountinfo").read_bytes()).hexdigest())

def group_scan(pgid):
    members=[];unknown=[]
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():continue
        try:
            item=process_identity(int(entry.name))
            if item["pgid"]==pgid:members.append(item)
        except (FileNotFoundError,ProcessLookupError):pass
        except (OSError,ValueError) as e:unknown.append(dict(pid=int(entry.name),error=str(e)[:160]))
    return dict(members=members,unknown=unknown)

def kernel_checks(observed,before,policy_installed=True):
    current=observed["status"];original=before["status"]
    return dict(uid=current.get("Uid","").split()==original.get("Uid","").split()==["0"]*4,
        gid=current.get("Gid","").split()==original.get("Gid","").split(),
        groups=current.get("Groups")==original.get("Groups"),
        capabilitiesPreserved=all(current.get(k)==original.get(k) and k in original for k in CAPS),
        noNewPrivs=current.get("NoNewPrivs")=="1",
        seccomp=current.get("Seccomp")==("2" if policy_installed else original.get("Seccomp")),
        allOriginalNamespaces=observed["namespaces"]==before["namespaces"])

def close_external_fds(libc):
    libc.syscall.restype=ctypes.c_long;ctypes.set_errno(0)
    if libc.syscall(ctypes.c_long(436),ctypes.c_uint(3),ctypes.c_uint(0xffffffff),ctypes.c_uint(0))!=0:
        raise OSError(ctypes.get_errno(),"close_range failed; no partial fallback")

def identity(path):
    real=Path(path).resolve(strict=True);v=real.lstat()
    item=dict(path=path,realPath=str(real),uid=v.st_uid,gid=v.st_gid,mode=oct(stat.S_IMODE(v.st_mode)),
              device=v.st_dev,inode=v.st_ino,kind="character" if stat.S_ISCHR(v.st_mode) else "directory" if stat.S_ISDIR(v.st_mode) else "regular" if stat.S_ISREG(v.st_mode) else "other")
    if stat.S_ISCHR(v.st_mode):item.update(major=os.major(v.st_rdev),minor=os.minor(v.st_rdev))
    return item

def access_metadata(path,meta,needed):
    # Root/capabilities are preserved. Observe ACLs, do not impose UID65534 DAC.
    # This does not open character devices or claim a successful native access.
    try:raw=os.getxattr(path,"system.posix_acl_access")
    except OSError as e:
        if e.errno not in (61,95):raise ValueError("ACL observation failed: "+path+" errno="+str(e.errno))
        raw=b""
    if raw:
        import struct
        if len(raw)<4 or len(raw)>4096 or (len(raw)-4)%8 or struct.unpack_from("<I",raw)[0]!=2:
            raise ValueError("Malformed/bounded POSIX ACL: "+path)
    return dict(identityMode=meta["mode"],requestedAccess=needed,credentials="original-root-capabilities",
        aclState="present" if raw else "absent-or-unsupported",aclSha256=hashlib.sha256(raw).hexdigest() if raw else None,
        nativeAccessVerified=False)

def traversal_access(chain):
    return [dict(path=meta["path"],access=access_metadata(meta["path"],meta,1)) for meta in chain]

def resource_inventory(m,raw):
    observed=[];errors=[]
    allmounts=s.mount_records(raw)
    for resource in m["resources"]:
        path=resource["path"];item=dict(resourceId=resource["resourceId"],path=path,rights=resource["rights"],errors=[])
        try:
            if resource.get("optional") and not os.path.lexists(path):
                item["absent"]=True;observed.append(item);continue
            current=identity(path);item["identity"]=current
            if "identity" in resource:
                if current!=resource["identity"]:raise ValueError("Registered identity drift: "+path)
            elif current["kind"]!=resource["kind"]:raise ValueError("Metadata kind drift: "+path)
            mount=s.covering_mount(raw,current["realPath"]);item["coveringMount"]=mount
            nested=[v for v in allmounts if current["kind"]=="directory" and v["mountPoint"].startswith(current["realPath"].rstrip("/")+"/")]
            item["nestedMounts"]=nested
            chain=s.require_trusted_directory_chain(str(Path(current["realPath"]).parent));item["ancestorChain"]=chain
            item["ancestorAccess"]=traversal_access(chain)
            if current["kind"]!="character":
                if path.startswith("/proc/") or path.startswith("/sys/"):
                    expected="proc" if path.startswith("/proc/") else "sysfs"
                    if current["uid"]!=0 or int(current["mode"],8)&0o022 or mount["filesystem"]!=expected:
                        raise ValueError("Unsafe kernel metadata resource: "+path)
                    item["mountDecision"]="exact-"+expected
                else:
                    if current["uid"]!=0 or int(current["mode"],8)&0o022:raise ValueError("Unsafe runtime resource: "+path)
                    item["mountDecision"]="observed-wide-read-"+mount["filesystem"]
                needed=5 if current["kind"]=="directory" else 4
            else:
                if (resource["rights"] not in ("device_read", "device_read_write") or "identity" not in resource
                    or mount["filesystem"]!="tmpfs" or mount["mountPoint"] not in ("/dev",current["realPath"]) or mount["device"]!="0:84"):
                    raise ValueError("Unregistered device/mount: "+path)
                item["mountDecision"]="exact-registered-tmpfs-character"
                needed=6 if resource["rights"]=="device_read_write" else 4
            item["accessMetadata"]=access_metadata(current["realPath"],current,needed)
        except (OSError,ValueError,StopIteration) as e:
            error=dict(path=path,type=type(e).__name__,detail=str(e)[:400]);item["errors"].append(error);errors.append(error)
        observed.append(item)
    counts={}
    for item in observed:
        fs=item.get("coveringMount",{}).get("filesystem","absent-or-unobserved")
        counts[fs]=counts.get(fs,0)+1
    return dict(resources=observed,errors=errors,passed=not errors,filesystemCounts=counts,
        mountinfoSha256=hashlib.sha256(raw.encode()).hexdigest(),resourcesCount=len(observed))

def registered_resources(m):
    with open("/proc/self/mountinfo","rb") as stream:raw=stream.read(1048577)
    if len(raw)>1048576:raise ValueError("Mountinfo exceeds fixed read bound")
    report=resource_inventory(m,raw.decode("utf-8"))
    if not report["passed"]:raise ValueError("Resource preflight failures: "+json.dumps(report["errors"],sort_keys=True))
    return report["resources"]

def subreaper(enable):
    libc=ctypes.CDLL(None,use_errno=True);current=ctypes.c_int()
    if libc.prctl(37,ctypes.byref(current),0,0,0)!=0:raise OSError(ctypes.get_errno(),"Cannot observe own subreaper state")
    if current.value!=(0 if enable else 1):raise ValueError("Unexpected own supervision state")
    if libc.prctl(36,1 if enable else 0,0,0,0)!=0:raise OSError(ctypes.get_errno(),"Cannot change own process subreaper")
    return dict(process=os.getpid(),enabled=enable,previous=current.value)

def reap_owned_group(pgid,deadline):
    reaped=[];signals=[]
    while True:
        while True:
            try:pid,status=os.waitpid(-pgid,os.WNOHANG)
            except ChildProcessError:break
            if pid==0:break
            reaped.append(dict(pid=pid,waitStatus=status))
        scan=s.group_scan(pgid)
        if scan==dict(members=[],unknown=[]):
            return dict(released=True,groupScan=scan,reaped=reaped,signals=signals)
        # Only directly adopted children in this original private process group.
        # PID/start/boot/group recheck immediately precedes an individual signal.
        for item in scan["members"]:
            if item["ppid"]==os.getpid() and item["state"]!="Z" and s.same_process(item):
                os.kill(item["pid"],signal.SIGKILL);signals.append(dict(pid=item["pid"],startTicks=item["startTicks"]))
        if time.monotonic()>=deadline:
            return dict(released=False,groupScan=scan,reaped=reaped,signals=signals,status="unknown")
        time.sleep(0.02)

def own_children_after_group_cleanup():
    # Trusted runtime may daemonize; process lifecycle is not filtered. Empty PGID
    # alone then cannot prove release; never ignore our adopted live/Z children.
    children=[];unknown=[]
    for entry in Path('/proc').iterdir():
        if not entry.name.isdigit():continue
        try:
            value=s.process_identity(int(entry.name))
            if value['ppid']==os.getpid():children.append(value)
        except (FileNotFoundError,ProcessLookupError):pass
        except (OSError,ValueError) as error:unknown.append(dict(pid=int(entry.name),detail=str(error)[:160]))
    return dict(children=children,unknown=unknown)

def reap_remaining_owned_children(deadline):
    # This new dedicated supervisor creates only its fixed child. After its
    # direct wait, remaining direct children can only be our adopted descendants.
    reaped=[];signals=[]
    while True:
        scan=own_children_after_group_cleanup()
        for item in scan["children"]:
            if not s.same_process(item):continue
            # Recheck parent separately: never signal a foreign/reparented PID.
            try:
                if s.process_identity(item["pid"])["ppid"]!=os.getpid():continue
            except (FileNotFoundError,ProcessLookupError):continue
            if item["state"]!="Z":
                try:os.kill(item["pid"],signal.SIGKILL)
                except ProcessLookupError:continue
                signals.append(dict(pid=item["pid"],startTicks=item["startTicks"]))
            try:pid,status=os.waitpid(item["pid"],os.WNOHANG)
            except ChildProcessError:continue
            if pid:reaped.append(dict(pid=pid,waitStatus=status))
        final=own_children_after_group_cleanup()
        released=not final["children"] and not final["unknown"]
        if released or time.monotonic()>=deadline:
            return dict(released=released,scan=final,reaped=reaped,signals=signals)
        time.sleep(0.02)
