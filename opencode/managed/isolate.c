// Stack a restrictive filter over RuntimeDefault before Node or its children run.
// The worker only accepts TCP requests. No outbound connections, even during
// the interval between pod creation and CNI policy convergence.
#include <errno.h>
#include <seccomp.h>
#include <stdio.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) return 2;
    scmp_filter_ctx filter = seccomp_init(SCMP_ACT_ALLOW);
    if (!filter) return 3;
    int deny[] = {SCMP_SYS(connect), SCMP_SYS(sendmsg), SCMP_SYS(sendmmsg),
                  SCMP_SYS(io_uring_setup), SCMP_SYS(io_uring_enter)};
    for (size_t i = 0; i < sizeof(deny)/sizeof(*deny); ++i)
        if (seccomp_rule_add(filter, SCMP_ACT_ERRNO(EPERM), deny[i], 0)) return 4;
    // Allow writes to an accepted socket with a null destination only.
    if (seccomp_rule_add(filter, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(sendto), 1,
                         SCMP_A4(SCMP_CMP_NE, 0))) return 5;
    if (seccomp_load(filter)) return 6;
    seccomp_release(filter);
    execvp(argv[1], argv + 1);
    perror("worker startup");
    return 7;
}
