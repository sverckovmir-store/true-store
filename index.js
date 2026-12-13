const TelegramBot = require('node-telegram-bot-api');
const express = require('express');

const app = express();
app.use(express.json());

const token = process.env.BOT_TOKEN;

if (!token) {
  console.error('Не задан BOT_TOKEN');
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(
    msg.chat.id,
    'Добро пожаловать в TRUE STORE! 🔥\n\nВыбери действие:',
    {
      reply_markup: {
        keyboard: [
          ['🛒 Каталог', '📦 Мои заказы'],
          ['💬 Поддержка']
        ],
        resize_keyboard: true
      }
    }
  );
});

bot.on('message', (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;

  if (msg.text === '🛒 Каталог') {
    bot.sendMessage(msg.chat.id, 'Каталог TRUE STORE скоро появится.');
  } else if (msg.text === '📦 Мои заказы') {
    bot.sendMessage(msg.chat.id, 'Пока у тебя нет заказов.');
  } else if (msg.text === '💬 Поддержка') {
    bot.sendMessage(msg.chat.id, 'Напиши свой вопрос одним сообщением.');
  } else {
    bot.sendMessage(msg.chat.id, 'Сообщение получено. Поддержка скоро ответит!');
  }
});

app.get('/', (req, res) => {
  res.send('TRUE STORE bot is running!');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server started on port ${PORT}`);
});
