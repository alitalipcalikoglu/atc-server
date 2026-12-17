# A clean server with systemd: only what every server image has, the rest is the installer's job.
ARG BASE
FROM $BASE
ENV container=docker DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq systemd systemd-sysv dbus openssh-server curl ca-certificates e2fsprogs kmod >/dev/null
# sysctl settings are the host's: nothing in here may set them at boot
RUN systemctl mask systemd-sysctl.service systemd-udevd.service systemd-logind.service getty.target console-getty.service
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
