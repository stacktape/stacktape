# Plain text output: the first group of commands in the CLI's help, run through the source CLI.
# The help is longer than the terminal and does not wrap its descriptions to the terminal width, so the tape shows only
# the first 13 lines, which fit, instead of letting the rest scroll past.
Source out/.look/look.tape
Require stacktape

Hide
Type "source shell/init.sh && clear"
Enter
Sleep 500ms
Show

Sleep 500ms
Type "stacktape help | head -n 13"
Sleep 400ms
Enter
Sleep 2s
Screenshot out/cli-help/cli-help.png
Sleep 4s
