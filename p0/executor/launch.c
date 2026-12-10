// Fixed Linux launcher: retain a kernel lease, or enter a preconfigured task cgroup before exec.
#define _GNU_SOURCE
#include <sys/file.h>
#include <sys/statfs.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <ctype.h>
static void fail(void) { fputs("EXECUTOR_LAUNCH_REFUSED\n",stderr); exit(70); }
static void expect(int dir, const char *file, const char *value) {
  int fd=openat(dir,file,O_RDONLY|O_NOFOLLOW); char text[128];
  if(fd<0)fail(); ssize_t n=read(fd,text,sizeof(text)-1); close(fd);
  if(n<0)fail(); text[n]=0; if(strcmp(text,value))fail();
}
int main(int argc,char **argv) {
  if(argc==2 && !strcmp(argv[1],"lease")) {
    int fd=open("executor/service.lock",O_RDWR|O_CREAT|O_NOFOLLOW,0600);
    if(fd<0 || flock(fd,LOCK_EX|LOCK_NB))fail();
    char descriptor[20];snprintf(descriptor,sizeof(descriptor),"%d",fd);
    if(setenv("MILY_EXECUTOR_LEASE_FD",descriptor,1))fail();
    // No CLOEXEC: the lease follows the supervisor PID, including SIGSTOP; SIGKILL releases it.
    execl("/usr/local/bin/node","node","executor/supervisor.mjs",(char*)NULL); fail();
  }
  if(argc!=3 || strcmp(argv[1],"job") || strlen(argv[2])!=24)fail();
  for(const char *p=argv[2];*p;p++)if(!(*p>='0'&&*p<='9')&&!(*p>='a'&&*p<='f'))fail();
  int root=open("/run/mily-cgroup",O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
  struct statfs fs; if(root<0 || fstatfs(root,&fs) || fs.f_type!=0x63677270)fail();
  char name[40];snprintf(name,sizeof(name),"job-%s",argv[2]);
  int dir=openat(root,name,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);close(root);if(dir<0)fail();
  expect(dir,"memory.max","201326592\n");expect(dir,"memory.swap.max","0\n");
  expect(dir,"memory.oom.group","1\n");expect(dir,"pids.max","32\n");
  int fd=openat(dir,"cgroup.procs",O_WRONLY|O_NOFOLLOW);if(fd<0)fail();
  if(dprintf(fd,"%d",getpid())<0)fail();close(fd);close(dir);
  execl("/usr/bin/prlimit","prlimit","--cpu=1:2","--core=0:0","--",
    "/probe/node_modules/workerd/bin/workerd","serve","--experimental","--control-fd=3","child.capnp",(char*)NULL);
  fail();
}
