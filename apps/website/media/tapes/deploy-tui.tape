# The deploy progress view from start to success, about 25 seconds.
#
# The typed command is the real one, but it runs the CLI's fake-data TUI demo (apps/cli/scripts/tui-demo.ts), so the
# recording needs no AWS account and shows the same project, stage and resources every time. The demo's 0.6 speed
# factor keeps the deploy itself around 15 seconds.
Source out/.look/look.tape

Hide
Type "source shell/init.sh && stacktape() { (cd ../../cli && bun scripts/tui-demo.ts deploy 0.6); } && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape deploy --stage production --region eu-west-1"
Sleep 600ms
Enter
# The confirmation prompt: long enough to read, then accept the default.
Sleep 2.5s
Enter
Sleep 15.5s
Screenshot out/deploy-tui/deploy-tui.png
# Hold the final frame so the result can be read before the video loops.
Sleep 3s
