import express from 'express';
import { PORT, TOTAL_PAGES } from './config';
import { renderPage, renderComplete } from './pages';
import { generateTextCaptcha } from './captcha';

const app = express();
app.use(express.urlencoded({ extended: true }));

app.get('/', (_req, res) => {
  res.redirect('/page-1');
});

// Fresh text CAPTCHA on demand — backs the in-page "new challenge" refresh
// control, so an unreadable render can be swapped for a new one (the agent's
// reliability strategy, exactly like a human clicking refresh).
app.get('/new-captcha', (_req, res) => {
  res.json(generateTextCaptcha());
});

for (let i = 1; i <= TOTAL_PAGES; i++) {
  app.get(`/page-${i}`, (_req, res) => {
    res.send(renderPage(i));
  });
}

app.post('/submit/:n', (req, res) => {
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1 || n > TOTAL_PAGES) {
    res.status(400).send('Invalid page number');
    return;
  }
  if (n < TOTAL_PAGES) {
    res.redirect(303, `/page-${n + 1}`);
  } else {
    res.redirect(303, '/complete');
  }
});

app.get('/complete', (_req, res) => {
  res.send(renderComplete());
});

app.listen(PORT, () => {
  console.log(`[Server] Mock application suite running at http://localhost:${PORT}`);
  console.log(`[Server] ${TOTAL_PAGES} pages ready: /page-1 through /page-${TOTAL_PAGES}`);
});
