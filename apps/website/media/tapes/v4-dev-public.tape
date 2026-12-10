# `stacktape dev` with `--public all`: a local container service, local PostgreSQL, a function deployed to AWS and the
# public HTTPS address for the service. About 20 seconds.
#
# The typed command is the real one, but it runs the CLI's release demo (apps/cli/scripts/release-demo.ts): the real
# dev dashboard and public URL session, with a fake tunnel client and no AWS calls.
Source out/.look/look.tape

Hide
Type "source shell/init.sh && stacktape() { (cd ../../cli && bun scripts/release-demo.ts dev-public); } && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape dev --stage dev --region eu-west-1 --resources all --public all"
Sleep 400ms
Enter
# The overview: the service's local and public addresses, the function in AWS and the local database.
Sleep 10s
# The Logs view: requests to the local service, the function's invocations and the local database.
Tab
Sleep 6s
Screenshot out/v4-dev-public/v4-dev-public.png
Sleep 3s
Hide
Ctrl+C
Sleep 1s
