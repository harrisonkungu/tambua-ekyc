import express from 'express';
import registerRouter from './register.js';
import apiKeysRouter from './apiKeys.js';
import webhooksRouter from './webhooks.js';
import analyticsRouter from './analytics.js';
import settingsRouter from './settings.js';
import profileRouter from './profile.js';
import testConsoleRouter from './testConsole.js';
import captureRouter from './capture.js';

const router = express.Router();

router.use(registerRouter);
router.use(apiKeysRouter);
router.use(webhooksRouter);
router.use(analyticsRouter);
router.use(settingsRouter);
router.use(profileRouter);
router.use(testConsoleRouter);
router.use(captureRouter);

export default router;
