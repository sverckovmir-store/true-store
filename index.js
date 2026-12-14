
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const path = require('path');

const app = express();
const token = process.env.BOT_TOKEN;
const webAppUrl = 'https://true-store.onrender.com';

if (!token) {
  throw new Error('Не задан BOT_TOKEN в Render');
}

const bot = new TelegramBot(token, { polling: true });

app.use(express.static(path.join(__dirname, 'public')));

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    '🔥 Добро пожаловать в TRUE STORE!\n\nНажми кнопку ниже, чтобы открыть магазин.',
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '🛍 Открыть TRUE STORE',
              web_app: { url: webAppUrl }
            }
          ]
        ]
      }
    }
  );
});

app.get('/health', (req, res) => {
  res.send('TRUE STORE is running!');
});

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
