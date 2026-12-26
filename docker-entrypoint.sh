# Runs the command as the owner of the folder logs/ on the computer, usually not root.
#
# On Linux a mounted folder keeps its owner. Any other user could not write into it, and what
# root writes there could not be changed later by the person who cloned the repository.
set -e

user=$(stat -c %u /app/logs)
group=$(stat -c %g /app/logs)
chown -R "$user:$group" /app/var

export HOME=/tmp  # the one of root is closed to everybody else
# exec: the command takes the place of this script, so it gets the signal to stop.
exec setpriv --reuid "$user" --regid "$group" --clear-groups "$@"
