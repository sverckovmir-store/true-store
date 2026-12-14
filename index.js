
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
    '🔥 TRUE STORE\n\n' +
    'Добро пожаловать в TRUE STORE!\n\n' +
    '🖤 Магазин игровой валюты для BLACK RUSSIA.\n\n' +
    'Здесь ты можешь выбрать нужное количество виртов и оформить заказ.\n\n' +
    '⭐ Удобно. Просто. Быстро.\n\n' +
    'TRUE STORE — твой магазин игровой валюты BLACK RUSSIA!',
    {
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: '🛍 Открыть магазин',
              web_app: { url: webAppUrl }
            }
          ],
          [
            {
              text: '📖 Как купить?',
              callback_data: 'how_to_buy'
            }
          ]
        ]
      }
    }
  );
});

bot.on('callback_query', async (query) => {
  if (query.data === 'how_to_buy') {
    await bot.answerCallbackQuery(query.id);

    return bot.sendMessage(
      query.message.chat.id,
      '📖 КАК СОВЕРШИТЬ ПОКУПКУ?\n\n' +
      '1️⃣ Нажми кнопку «🛍 Открыть магазин».\n\n' +
      '2️⃣ Выбери нужное количество виртов.\n\n' +
      '3️⃣ Проверь стоимость заказа.\n\n' +
      '4️⃣ Следуй инструкциям для оплаты.\n\n' +
      '5️⃣ После оплаты ожидай подтверждения заказа.\n\n' +
      '🖤 Спасибо, что выбираешь TRUE STORE!'
    );
  }
});

app.get('/health', (req, res) => {
  res.send('TRUE STORE is running!');
});

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
