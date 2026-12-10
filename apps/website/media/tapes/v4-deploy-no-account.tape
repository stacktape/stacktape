# A first deploy of my-app/dev without a Stacktape login: the cost estimate, the progress, the result with the URL and
# the one hint about `stacktape connect`. About 22 seconds.
#
# The typed command is the real one, but it runs the CLI's release demo (apps/cli/scripts/release-demo.ts): the real
# progress view, cost estimator, result and hint, with synthetic data and no AWS calls.
Source out/.look/look.tape

Hide
Type "source shell/init.sh && stacktape() { (cd ../../cli && bun scripts/release-demo.ts deploy-no-account); } && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape deploy --project my-app --stage dev --region eu-west-1"
Sleep 400ms
Enter
Sleep 15s
Screenshot out/v4-deploy-no-account/v4-deploy-no-account.png
# Hold the final frame so the result and the hint can be read before the video loops.
Sleep 5s
