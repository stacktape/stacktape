# A deploy whose release command (`npx prisma migrate deploy`) fails: the deploy stops before any service changes, the
# task's log lines print and the CLI says what to do next. About 20 seconds.
#
# The typed command is the real one, but it runs the CLI's release demo (apps/cli/scripts/release-demo.ts): the real
# release command runner and error output, with a fake ECS task and log stream instead of AWS.
Source out/.look/look.tape

Hide
Type "source shell/init.sh && stacktape() { (cd ../../cli && bun scripts/release-demo.ts release-command-failed); } && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape deploy --project my-app --stage dev --region eu-west-1"
Sleep 400ms
Enter
Wait@40s /\$\s*$/
Screenshot out/v4-release-command-failed/v4-release-command-failed.png
# Hold the final frame so the log lines and the error can be read before the video loops.
Sleep 5s
