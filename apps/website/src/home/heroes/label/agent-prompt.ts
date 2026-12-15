/**
 * What "or copy a setup prompt for your coding agent" puts on the clipboard: the instructions a visitor pastes into
 * their coding agent instead of running the command themselves. Edit the words here.
 */
export const AGENT_SETUP_PROMPT = `Set up Stacktape for this project.
1. In the repository root, run \`npx stacktape init --headless\`. It reads the project and writes a Stacktape configuration. It does not deploy anything.
2. Show me the resources it proposes and what each one is for.
3. Do not deploy or change AWS until I say so.
Documentation written for agents: https://docs.stacktape.com/llms.txt
To use Stacktape's tools directly, run \`npm install -g stacktape\`, then \`stacktape mcp add\`.`;
