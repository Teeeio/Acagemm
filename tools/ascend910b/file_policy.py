"""Linux5.15 AArch64 ordinary-file write boundary; reads use existing DAC."""
import ctypes, errno, hashlib, os, struct
AUDIT_ARCH=0xC00000B7
ALLOW,DENY,KILL=0x7FFF0000,0x00050001,0x80000000
# Read/list/execute use existing container DAC; only filesystem writes handled.
HANDLED_FS=((1<<13)-1) & ~((1<<0)|(1<<2)|(1<<3))
READ_FILE,READ_DIR=1<<2,1<<3
READ_EXEC=READ_FILE|READ_DIR|1
DEVICE_RW=1<<1  # Device WRITE_FILE only; reading is not Landlock-confined.
WORK_FS=HANDLED_FS & ~((1<<6)|(1<<9)|(1<<11))
# ABI1 has no truncate/metadata or file-receive hook. Block only these file
# mutation/acquisition gaps and detached/reconfigured filesystem entry points.
# No added credentials, capability, process-lifecycle or network namespace policy.
DENIED={
 "setxattr":5,"lsetxattr":6,"fsetxattr":7,"removexattr":14,"lremovexattr":15,"fremovexattr":16,
 "truncate":45,"fchmod":52,"fchmodat":53,"fchownat":54,"fchown":55,"utimensat":88,
 "open_by_handle_at":265,"io_uring_setup":425,
 "fsconfig":431,"fsmount":432,"mount_setattr":442,
 "openat2":437,"recvmsg":212,"recvmmsg":243
}
# Ioctl type bytes are shared with Ascend TRS/XSMEM and version queries.
# Deny full unsigned32 request values, NEVER the whole f/X/0x94/v namespace.
# Source-derived Linux 5.15 LP64 file mutation / path-bypass requests are pinned
# in IOCTL_MUTATION_ABI.json. Some administrative commands can mutate conditionally.
# Other requests use the original device/DAC policy. This fixed trusted diagnostic
# is not a generic unknown-filesystem or arbitrary-driver-code sandbox.
FILE_MUTATION_IOCTLS={
    0x40106614: 'FS_IOC_GET_ENCRYPTION_PWSALT',  # ext4 may journal a newly generated salt.
    0x40086602: 'FS_IOC_SETFLAGS',
    0x40046602: 'FS_IOC32_SETFLAGS',
    0x40087602: 'FS_IOC_SETVERSION',
    0x40047602: 'FS_IOC32_SETVERSION',
    0x401c5820: 'FS_IOC_FSSETXATTR',
    0x41009432: 'FS_IOC_SETFSLABEL',
    0x40049409: 'FICLONE',
    0x4020940d: 'FICLONERANGE',
    0xc0189436: 'FIDEDUPERANGE',
    0xc0045877: 'FIFREEZE',
    0xc0045878: 'FITHAW',
    0xc0185879: 'FITRIM',
    0x40086604: 'EXT4_IOC_SETVERSION',
    0x40046604: 'EXT4_IOC32_SETVERSION',
    0x40086606: 'EXT4_IOC_SETRSVSZ',
    0x40046606: 'EXT4_IOC32_SETRSVSZ',
    0x40086607: 'EXT4_IOC_GROUP_EXTEND',
    0x40046607: 'EXT4_IOC32_GROUP_EXTEND',
    0x40286608: 'EXT4_IOC_GROUP_ADD',
    0x00006609: 'EXT4_IOC_MIGRATE',
    0x0000660c: 'EXT4_IOC_ALLOC_DA_BLKS',
    0xc028660f: 'EXT4_IOC_MOVE_EXT',
    0x40086610: 'EXT4_IOC_RESIZE_FS',
    0x00006611: 'EXT4_IOC_SWAP_BOOT',
    0x00006628: 'EXT4_IOC_CLEAR_ES_CACHE',
    0x4004662b: 'EXT4_IOC_CHECKPOINT',
    0x8004587d: 'EXT4_IOC_SHUTDOWN',
    0x4030580a: 'XFS_IOC_ALLOCSP',
    0x4030580b: 'XFS_IOC_FREESP',
    0x40305824: 'XFS_IOC_ALLOCSP64',
    0x40305825: 'XFS_IOC_FREESP64',
    0x40085827: 'XFS_IOC_FSSETDM',
    0x40305828: 'XFS_IOC_RESVSP',
    0x40305829: 'XFS_IOC_UNRESVSP',
    0x4030582a: 'XFS_IOC_RESVSP64',
    0x4030582b: 'XFS_IOC_UNRESVSP64',
    0x40305839: 'XFS_IOC_ZERO_RANGE',
    0x8080583a: 'XFS_IOC_FREE_EOFBLOCKS',
    0xc040583c: 'XFS_IOC_SCRUB_METADATA',
    0xc038586b: 'XFS_IOC_OPEN_BY_HANDLE',
    0xc0c0586d: 'XFS_IOC_SWAPEXT',
    0x4010586e: 'XFS_IOC_FSGROWFSDATA',
    0x4008586f: 'XFS_IOC_FSGROWFSLOG',
    0x40105870: 'XFS_IOC_FSGROWFSRT',
    0xc0105872: 'XFS_IOC_SET_RESBLKS',
    0x40085874: 'XFS_IOC_ERROR_INJECTION',
    0x40085875: 'XFS_IOC_ERROR_CLEARALL',
    0x40405879: 'XFS_IOC_FSSETDM_BY_HANDLE',
    0x4048587b: 'XFS_IOC_ATTRMULTI_BY_HANDLE',
    0x50009401: 'BTRFS_IOC_SNAP_CREATE',
    0x50009402: 'BTRFS_IOC_DEFRAG',
    0x50009403: 'BTRFS_IOC_RESIZE',
    0x50009404: 'BTRFS_IOC_SCAN_DEV',
    0x50009405: 'BTRFS_IOC_FORGET_DEV',
    0x00009406: 'BTRFS_IOC_TRANS_START',
    0x00009407: 'BTRFS_IOC_TRANS_END',
    0x5000940a: 'BTRFS_IOC_ADD_DEV',
    0x5000940b: 'BTRFS_IOC_RM_DEV',
    0x5000940c: 'BTRFS_IOC_BALANCE',
    0x5000940e: 'BTRFS_IOC_SUBVOL_CREATE',
    0x5000940f: 'BTRFS_IOC_SNAP_DESTROY',
    0x40309410: 'BTRFS_IOC_DEFRAG_RANGE',
    0x40089413: 'BTRFS_IOC_DEFAULT_SUBVOL',
    0x50009417: 'BTRFS_IOC_SNAP_CREATE_V2',
    0x50009418: 'BTRFS_IOC_SUBVOL_CREATE_V2',
    0x4008941a: 'BTRFS_IOC_SUBVOL_SETFLAGS',
    0xc400941b: 'BTRFS_IOC_SCRUB',
    0x0000941c: 'BTRFS_IOC_SCRUB_CANCEL',
    0xc4009420: 'BTRFS_IOC_BALANCE_V2',
    0x40049421: 'BTRFS_IOC_BALANCE_CTL',
    0xc0c89425: 'BTRFS_IOC_SET_RECEIVED_SUBVOL',
    0xc0109428: 'BTRFS_IOC_QUOTA_CTL',
    0x40189429: 'BTRFS_IOC_QGROUP_ASSIGN',
    0x4010942a: 'BTRFS_IOC_QGROUP_CREATE',
    0x8030942b: 'BTRFS_IOC_QGROUP_LIMIT',
    0x4040942c: 'BTRFS_IOC_QUOTA_RESCAN',
    0xc4089434: 'BTRFS_IOC_GET_DEV_STATS',
    0xca289435: 'BTRFS_IOC_DEV_REPLACE',
    0x40309439: 'BTRFS_IOC_SET_FEATURES',
    0x5000943a: 'BTRFS_IOC_RM_DEV_V2',
    0x5000943f: 'BTRFS_IOC_SNAP_DESTROY_V2',
    0x800c6613: 'FS_IOC_SET_ENCRYPTION_POLICY',
    0xc0506617: 'FS_IOC_ADD_ENCRYPTION_KEY',
    0xc0406618: 'FS_IOC_REMOVE_ENCRYPTION_KEY',
    0xc0406619: 'FS_IOC_REMOVE_ENCRYPTION_KEY_ALL_USERS',
    0x40806685: 'FS_IOC_ENABLE_VERITY',
}

def seccomp_program():
    p=[(0x20,0,0,4),(0x15,1,0,AUDIT_ARCH),(0x06,0,0,KILL),(0x20,0,0,0)]
    def special(nr,body):
        if len(body)>255:raise ValueError("BPF jump overflow")
        p.append((0x15,0,len(body),nr));p.extend(body)
    # OPEN_FMODE(3)==0 bypasses ABI1 READ_FILE/WRITE_FILE checks. Refuse
    # access-mode3 for EVERY flag combination, before considering O_TRUNC.
    special(56,[(0x20,0,0,32),(0x54,0,0,3),(0x15,0,1,3),(0x06,0,0,DENY),
                (0x20,0,0,32),(0x45,1,0,0x200),(0x06,0,0,ALLOW),
                (0x20,0,0,32),(0x54,0,0,3),(0x15,0,1,1),(0x06,0,0,ALLOW),
                (0x15,0,1,2),(0x06,0,0,ALLOW),(0x06,0,0,DENY)])
    # Native ioctl truncates command to unsigned32; compare the complete value.
    body=[(0x20,0,0,24)]
    for request in sorted(FILE_MUTATION_IOCTLS):
        body.extend([(0x15,0,1,request),(0x06,0,0,DENY)])
    body.append((0x06,0,0,ALLOW));special(29,body)
    # open_tree without CLONE is O_PATH only. Detached mount copies are not
    # part of this fixed resource topology. Other mount mutations are denied by
    # Landlock's mount/move_mount/umount/remount/pivot_root hooks, even for root.
    special(428,[(0x20,0,0,32),(0x45,0,1,1),(0x06,0,0,DENY),(0x06,0,0,ALLOW)])
    for nr in sorted(set(DENIED.values())):p.extend([(0x15,0,1,nr),(0x06,0,0,DENY)])
    p.append((0x06,0,0,ALLOW));return p

def program_bytes():return b"".join(struct.pack("<HBBI",*i) for i in seccomp_program())
def policy_digest():return hashlib.sha256(program_bytes()).hexdigest()
class RuleSet(ctypes.Structure):
    _fields_ = [('handled_access_fs',ctypes.c_uint64)]

class PathBeneath(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access',ctypes.c_uint64), ('parent_fd',ctypes.c_int32)]

class SockFilter(ctypes.Structure):
    _fields_ = [('code',ctypes.c_uint16), ('jt',ctypes.c_uint8),
                ('jf',ctypes.c_uint8), ('k',ctypes.c_uint32)]

class SockFprog(ctypes.Structure):
    _fields_ = [('len',ctypes.c_ushort), ('filter',ctypes.POINTER(SockFilter))]

def checked_syscall(libc, number, *args):
    libc.syscall.restype = ctypes.c_long; ctypes.set_errno(0)
    rc = libc.syscall(ctypes.c_long(number), *args)
    if rc < 0: raise OSError(ctypes.get_errno(), 'fixed syscall failed: '+str(number))
    return int(rc)

def apply_landlock(libc, rules):
    abi = checked_syscall(libc,444,ctypes.c_void_p(None),ctypes.c_size_t(0),ctypes.c_uint(1))
    if abi != 1: raise ValueError('Expected observed ABI1; policy change requires review')
    attr = RuleSet(HANDLED_FS)
    fd = checked_syscall(libc,444,ctypes.byref(attr),ctypes.c_size_t(ctypes.sizeof(attr)),ctypes.c_uint(0))
    try:
        for path,rights in rules:
            path_fd = os.open(path,os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneath(rights,path_fd)
                checked_syscall(libc,445,ctypes.c_int(fd),ctypes.c_int(1),ctypes.byref(rule),ctypes.c_uint(0))
            finally: os.close(path_fd)
        checked_syscall(libc,446,ctypes.c_int(fd),ctypes.c_uint(0))
    finally: os.close(fd)
    return abi

def apply_seccomp(libc):
    instructions = seccomp_program()
    array = (SockFilter*len(instructions))(*(SockFilter(*i) for i in instructions))
    prog = SockFprog(len(instructions),array)
    checked_syscall(libc,277,ctypes.c_uint(1),ctypes.c_uint(0),ctypes.byref(prog))
    return policy_digest()
