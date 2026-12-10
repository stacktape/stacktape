# The same stage deployed twice, about 25 seconds. The first deploy changes an environment variable, so the CLI deploys
# through CloudFormation and prints why. The second changes only code, so the CLI updates the service directly.
#
# The typed commands are the real ones, but they run the CLI's release demo (apps/cli/scripts/release-demo.ts): the
# real progress view, estimator and full-deploy check, with synthetic data and no AWS calls. Durations are synthetic.
Source out/.look/look.tape

Hide
Type "source shell/init.sh && set -o history && run=0 && stacktape() { run=$((run + 1)); (cd ../../cli && bun scripts/release-demo.ts fast-deploy 1 $run); } && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape deploy --project my-app --stage dev --region eu-west-1"
Sleep 400ms
Enter
# The same command again, recalled with the up arrow once the first deploy has ended and the prompt is back.
Wait@30s /\$\s*$/
Sleep 600ms
Up
Sleep 700ms
Enter
Wait@30s /\$\s*$/
Screenshot out/v4-fast-deploy/v4-fast-deploy.png
Sleep 3s
