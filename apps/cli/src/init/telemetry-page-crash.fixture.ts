import { parsePageCrash } from './server/page-crash';
import { reportInitPageCrash } from '@utils/telemetry';

const crash = parsePageCrash({
  name: 'TypeError',
  message: "Cannot read properties of undefined (reading 'customer-service-name')",
  stack: `TypeError: Cannot read properties of undefined (reading 'customer-service-name')
    at ReviewList (http://127.0.0.1:41233/assets/index.js:9:120)
    at renderRoot (http://127.0.0.1:41233/assets/index.js:4:2)`,
  screen: 'review',
  stopped: true
})!;

void reportInitPageCrash({ ...crash, invocationId: 'synthetic-invocation' }).then(() => console.log('crash-reported'));
