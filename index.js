const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json({ limit: '100kb' }));

for (const key of [
  'BOT_TOKEN',
  'ADMIN_ID',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY'
]) {
  if (!process.env[key]) {
    console.error(`Не задана переменная: ${key}`);
    process.exit(1);
  }
}

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = String(process.env.ADMIN_ID);
const WEB_APP_URL = 'https://true-store.onrender.com';
const BOT_USERNAME = 'blackstoretrue_bot';
const REFERRAL_CHANNEL = '@channeltruestore';
const REFERRAL_CHANNEL_URL = 'https://t.me/channeltruestore';

const bot = new TelegramBot(BOT_TOKEN, { polling: false });

const db = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const CURRENCY_PACKAGES = [
  { amount: 50000, stars: 2 },
  { amount: 100000, stars: 4 },
  { amount: 200000, stars: 7 },
  { amount: 300000, stars: 10 },
  { amount: 500000, stars: 17 },
  { amount: 1000000, stars: 33 }
];

function calculateStars(amount) {
  const pack = CURRENCY_PACKAGES.find(
    item => item.amount === Number(amount)
  );
  return pack ? pack.stars : null;
}

function sendError(res, message, status = 400) {
  return res.status(status).json({ ok: false, error: message });
}

function formatNumber(number) {
  return Number(number || 0).toLocaleString('ru-RU');
}

function getTelegramUser(initData) {
  if (!initData || typeof initData !== 'string') return null;

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;

    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const calculatedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const actual = Buffer.from(calculatedHash, 'hex');
    const expected = Buffer.from(hash, 'hex');

    if (
      actual.length !== expected.length ||
      !crypto.timingSafeEqual(actual, expected)
    ) return null;

    const authDate = Number(params.get('auth_date'));
    const now = Math.floor(Date.now() / 1000);

    if (!authDate || now - authDate > 86400 || authDate > now + 60) {
      return null;
    }

    const userData = params.get('user');
    if (!userData) return null;

    const user = JSON.parse(userData);
    return user.id ? user : null;
  } catch (error) {
    console.error('Ошибка проверки Telegram:', error.message);
    return null;
  }
}

function getUser(req) {
  return getTelegramUser(req.body?.initData);
}

function requireAdmin(user) {
  return Boolean(user && String(user.id) === ADMIN_ID);
}

// Запуск бота по реферальной ссылке.
bot.onText(/\/start(?:\s+(.+))?/, async (msg, match) => {
  try {
    const invitedId = String(msg.from.id);
    const payload = String(match?.[1] || '').trim();

    if (payload.startsWith('ref_')) {
      const referrerId = payload.slice(4);

      if (
        /^\d{1,20}$/.test(referrerId) &&
        referrerId !== invitedId
      ) {
        const { error } = await db
          .from('referral_pending')
          .upsert(
            {
              invited_telegram_id: invitedId,
              referrer_telegram_id: referrerId
            },
            {
              onConflict: 'invited_telegram_id',
              ignoreDuplicates: true
            }
          );

        if (error) {
          console.error('Ошибка сохранения приглашения:', error.message);
        } else {
          await bot.sendMessage(
            msg.chat.id,
            '🤝 РЕФЕРАЛЬНАЯ ПРОГРАММА TRUE STORE\n\n' +
            'Чтобы приглашение засчиталось:\n' +
            '1. Подпишись на наш Telegram-канал.\n' +
            '2. Нажми кнопку проверки подписки.\n\n' +
            'Твой друг получит 500 000 виртов после подтверждения первых трёх приглашённых пользователей.',
            {
              reply_markup: {
                inline_keyboard: [
                  [{
                    text: '📢 Подписаться на канал',
                    url: REFERRAL_CHANNEL_URL
                  }],
                  [{
                    text: '✅ Я подписался — проверить',
                    callback_data: 'verify_referral'
                  }],
                  [{
                    text: '🛍 Открыть TRUE STORE',
                    web_app: { url: WEB_APP_URL }
                  }]
                ]
              }
            }
          );
          return;
        }
      }
    }

    await bot.sendMessage(
      msg.chat.id,
      '🖤 TRUE STORE\n\n' +
      'Покупай вирты для BLACK RUSSIA за Telegram Stars.\n' +
      'После оплаты администратор передаст вирты на сервере.\n' +
      'Статус заказа можно отслеживать в магазине.',
      {
        reply_markup: {
          inline_keyboard: [[
            {
              text: '🛍 Открыть TRUE STORE',
              web_app: { url: WEB_APP_URL }
            }
          ]]
        }
      }
    );
  } catch (error) {
    console.error('Ошибка /start:', error.message);
  }
});

// Проверка подписки приглашённого на канал.
bot.on('callback_query', async query => {
  if (query.data !== 'verify_referral') return;

  try {
    const invitedId = String(query.from.id);

    const { data: pending, error: pendingError } = await db
      .from('referral_pending')
      .select('referrer_telegram_id')
      .eq('invited_telegram_id', invitedId)
      .maybeSingle();

    if (pendingError) {
      console.error('Ошибка поиска приглашения:', pendingError.message);
      await bot.answerCallbackQuery(query.id, {
        text: 'Ошибка проверки. Попробуй позже.',
        show_alert: true
      });
      return;
    }

    if (!pending) {
      await bot.answerCallbackQuery(query.id, {
        text: 'Приглашение не найдено или уже обработано.',
        show_alert: true
      });
      return;
    }

    const member = await bot.getChatMember(
      REFERRAL_CHANNEL,
      Number(invitedId)
    );

    const subscribed =
      ['creator', 'administrator', 'member'].includes(member.status) ||
      (member.status === 'restricted' && member.is_member === true);

    if (!subscribed) {
      await bot.answerCallbackQuery(query.id, {
        text: 'Сначала подпишись на канал, затем проверь ещё раз.',
        show_alert: true
      });
      return;
    }

    const referrerId = String(pending.referrer_telegram_id);

    const { data: rpcData, error: rpcError } = await db.rpc(
      'qualify_referral',
      {
        p_referrer_id: referrerId,
        p_invited_id: invitedId
      }
    );

    if (rpcError) {
      console.error('Ошибка подтверждения реферала:', rpcError.message);
      await bot.answerCallbackQuery(query.id, {
        text: 'Не удалось засчитать приглашение. Попробуй позже.',
        show_alert: true
      });
      return;
    }

    const result = Array.isArray(rpcData) ? rpcData[0] : rpcData;

    if (!result?.registered) {
      const { data: existing, error: existingError } = await db
        .from('referral_verified')
        .select('invited_telegram_id')
        .eq('invited_telegram_id', invitedId)
        .eq('referrer_telegram_id', referrerId)
        .maybeSingle();

      if (existingError || !existing) {
        await bot.answerCallbackQuery(query.id, {
          text: 'Не удалось подтвердить приглашение.',
          show_alert: true
        });
        return;
      }
    }

    await db
      .from('referral_pending')
      .delete()
      .eq('invited_telegram_id', invitedId);

    await bot.answerCallbackQuery(query.id, {
      text: result?.registered
        ? 'Подписка подтверждена! Приглашение засчитано.'
        : 'Подписка подтверждена. Приглашение уже было засчитано.',
      show_alert: true
    });

    await bot.sendMessage(
      query.from.id,
      '✅ Подписка подтверждена!\n\n' +
      'Твоё приглашение засчитано. Спасибо за участие в TRUE STORE!'
    );

    if (result?.reward_created) {
      try {
        await bot.sendMessage(
          Number(referrerId),
          '🎉 ПОЗДРАВЛЯЕМ!\n\n' +
          'Первые три приглашённых друга выполнили условия реферальной программы.\n\n' +
          '🏆 Твоя единственная награда: 500 000 виртов.\n' +
          'Открой раздел «Рефералы» в TRUE STORE и нажми «ЗАКАЗАТЬ ВЫДАЧУ», чтобы отправить игровые данные администратору.\n\n' +
          'Повторных реферальных наград нет.',
          {
            reply_markup: {
              inline_keyboard: [[
                {
                  text: '🤝 Открыть рефералы',
                  web_app: { url: WEB_APP_URL }
                }
              ]]
            }
          }
        );
      } catch (notifyError) {
        console.error(
          'Не удалось уведомить о награде:',
          notifyError.message
        );
      }
    }

    console.log(`Подтверждён реферал: ${referrerId} -> ${invitedId}`);
  } catch (error) {
    console.error('Ошибка проверки подписки:', error.message);

    try {
      await bot.answerCallbackQuery(query.id, {
        text: 'Не удалось проверить подписку. Убедись, что бот является администратором канала, и попробуй позже.',
        show_alert: true
      });
    } catch (_) {}
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'TRUE STORE' });
});

// Баланс: сумма оплаченных, но ещё не закрытых заказов.
app.post('/api/balance', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('orders')
    .select('amount')
    .eq('telegram_user_id', String(user.id))
    .eq('order_type', 'currency')
    .eq('status', 'paid')
    .eq('fulfillment_status', 'waiting');

  if (error) {
    console.error('Ошибка баланса:', error.message);
    return sendError(res, 'Не удалось загрузить баланс.', 500);
  }

  const available = (data || []).reduce(
    (sum, order) => sum + Number(order.amount || 0),
    0
  );

  res.json({ ok: true, available, frozen: 0 });
});

// Реферальная информация текущего пользователя.
app.post('/api/referrals', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const telegramId = String(user.id);

  const { count, error: countError } = await db
    .from('referral_verified')
    .select('invited_telegram_id', {
      count: 'exact',
      head: true
    })
    .eq('referrer_telegram_id', telegramId);

  if (countError) {
    console.error('Ошибка подсчёта рефералов:', countError.message);
    return sendError(res, 'Не удалось загрузить рефералов.', 500);
  }

  const { data: rewards, error: rewardsError } = await db
    .from('referral_campaign_rewards')
    .select(
      'id, referrer_telegram_id, amount, status, created_at, paid_at, game_nickname, game_server, game_bank_account, requested_at'
    )
    .eq('referrer_telegram_id', telegramId)
    .order('created_at', { ascending: true });

  if (rewardsError) {
    console.error('Ошибка загрузки наград:', rewardsError.message);
    return sendError(res, 'Не удалось загрузить награды.', 500);
  }

  const invitedCount = Number(count || 0);

  res.json({
    ok: true,
    inviteLink: `https://t.me/${BOT_USERNAME}?start=ref_${telegramId}`,
    invitedCount,
    progress: Math.min(invitedCount, 3),
    remaining: Math.max(0, 3 - invitedCount),
    rewards: rewards || []
  });
});

// Создание заявки на выдачу реферальной награды.
app.post('/api/referrals/request', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const telegramId = String(user.id);
  const nickname = String(req.body?.gameNickname || '').trim();
  const server = String(req.body?.gameServer || '').trim();
  const bankAccount = String(req.body?.gameBankAccount || '').trim();

  if (!nickname || !server || !bankAccount) {
    return sendError(res, 'Заполни все три игровых поля.');
  }

  if (
    nickname.length > 50 ||
    server.length > 60 ||
    bankAccount.length > 40
  ) {
    return sendError(res, 'Проверь длину введённых данных.');
  }

  const { data: reward, error: readError } = await db
    .from('referral_campaign_rewards')
    .select('id, amount, status')
    .eq('referrer_telegram_id', telegramId)
    .maybeSingle();

  if (readError) {
    console.error('Ошибка поиска реферальной награды:', readError.message);
    return sendError(res, 'Не удалось проверить награду.', 500);
  }

  if (!reward) {
    return sendError(
      res,
      'Награда пока недоступна. Сначала пригласи трёх друзей.'
    );
  }

  if (reward.status !== 'available') {
    return sendError(
      res,
      reward.status === 'requested'
        ? 'Заявка уже отправлена. Дождись выдачи.'
        : 'Эта награда уже выдана.'
    );
  }

  const { data: updated, error: updateError } = await db
    .from('referral_campaign_rewards')
    .update({
      status: 'requested',
      game_nickname: nickname,
      game_server: server,
      game_bank_account: bankAccount,
      requested_at: new Date().toISOString()
    })
    .eq('id', reward.id)
    .eq('status', 'available')
    .select('id, referrer_telegram_id, amount, game_nickname, game_server, game_bank_account, requested_at')
    .maybeSingle();

  if (updateError) {
    console.error('Ошибка создания заявки:', updateError.message);
    return sendError(res, 'Не удалось отправить заявку.', 500);
  }

  if (!updated) {
    return sendError(res, 'Заявка уже создана или награда недоступна.');
  }

  try {
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
    const username = user.username ? `@${user.username}` : 'не указан';

    await bot.sendMessage(
      ADMIN_ID,
      '🤝 НОВАЯ ЗАЯВКА НА РЕФЕРАЛЬНУЮ НАГРАДУ\n\n' +
      `👤 Пользователь: ${name || 'не указано'}\n` +
      `Username: ${username}\n` +
      `🆔 Telegram ID: ${telegramId}\n` +
      `💰 Награда: ${formatNumber(updated.amount)} виртов\n\n` +
      `🎮 Ник: ${updated.game_nickname}\n` +
      `🌐 Сервер: ${updated.game_server}\n` +
      `🏦 Банковский счёт: ${updated.game_bank_account}\n\n` +
      'Передай вирты в игре, затем подтверди выдачу в админке TRUE STORE.'
    );
  } catch (notifyError) {
    console.error('Не удалось уведомить администратора:', notifyError.message);
  }

  res.json({
    ok: true,
    message: 'Заявка отправлена! Ожидай выдачи виртов администратором.'
  });
});

// Создание заказа магазина.
app.post('/api/create-order', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const amount = Number(req.body?.amount);
  const stars = calculateStars(amount);

  const nickname = String(req.body?.gameNickname || '').trim();
  const server = String(req.body?.gameServer || '').trim();
  const bankAccount = String(req.body?.gameBankAccount || '').trim();

  if (!stars) return sendError(res, 'Такого пакета нет в магазине.');

  if (!nickname || !server || !bankAccount) {
    return sendError(res, 'Заполни все данные персонажа.');
  }

  if (
    nickname.length > 50 ||
    server.length > 60 ||
    bankAccount.length > 40
  ) {
    return sendError(res, 'Проверь длину введённых данных.');
  }

  const { data: order, error } = await db
    .from('orders')
    .insert({
      telegram_user_id: String(user.id),
      amount,
      package_amount: amount,
      stars_price: stars,
      game_nickname: nickname,
      game_server: server,
      game_bank_account: bankAccount,
      order_type: 'currency',
      status: 'pending',
      fulfillment_status: 'waiting'
    })
    .select('id')
    .single();

  if (error || !order) {
    console.error('Ошибка создания заказа:', error?.message);
    return sendError(res, 'Не удалось создать заказ.', 500);
  }

  try {
    await bot.sendInvoice(
      user.id,
      `Покупка ${formatNumber(amount)} виртов`,
      `TRUE STORE — ${formatNumber(amount)} виртов для BLACK RUSSIA.`,
      `ts_order_${order.id}_${user.id}`,
      '',
      'XTR',
      [{ label: `${formatNumber(amount)} виртов`, amount: stars }]
    );

    res.json({
      ok: true,
      orderId: order.id,
      message: 'Счёт отправлен в Telegram.'
    });
  } catch (error) {
    console.error('Ошибка отправки счёта:', error.message);

    await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', order.id);

    return sendError(res, 'Не удалось отправить счёт в Telegram.', 500);
  }
});
// Заказы покупателя.
app.post('/api/orders', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('orders')
    .select(
      'id, amount, stars_price, status, fulfillment_status, created_at, game_nickname, game_server, game_bank_account'
    )
    .eq('telegram_user_id', String(user.id))
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Ошибка заказов:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

// Поддержка.
app.post('/api/support', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const message = String(req.body?.message || '').trim();

  if (!message) return sendError(res, 'Напиши сообщение.');
  if (message.length > 1000) {
    return sendError(res, 'Максимум 1000 символов.');
  }

  const username = user.username ? `@${user.username}` : 'не указан';
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');

  try {
    await bot.sendMessage(
      ADMIN_ID,
      '📩 Обращение TRUE STORE\n\n' +
      `Пользователь: ${name || 'не указано'}\n` +
      `Username: ${username}\n` +
      `Telegram ID: ${user.id}\n\n` +
      `Сообщение:\n${message}`
    );

    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка поддержки:', error.message);
    return sendError(res, 'Не удалось отправить сообщение.', 500);
  }
});

// Заказы для администратора.
app.post('/api/admin/data', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const { data, error } = await db
    .from('orders')
    .select(
      'id, telegram_user_id, amount, stars_price, status, fulfillment_status, created_at, game_nickname, game_server, game_bank_account'
    )
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    console.error('Ошибка админ-заказов:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

// Реферальные награды для администратора.
app.post('/api/admin/referrals', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const { data, error } = await db
    .from('referral_campaign_rewards')
    .select(
      'id, referrer_telegram_id, amount, status, created_at, paid_at, game_nickname, game_server, game_bank_account, requested_at'
    )
    .order('created_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error('Ошибка админ-рефералов:', error.message);
    return sendError(res, 'Не удалось загрузить реферальные награды.', 500);
  }

  res.json({ ok: true, rewards: data || [] });
});

// Подтверждение фактической выдачи реферальной награды.
app.post('/api/admin/pay-referral', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const rewardId = Number(req.body?.rewardId);

  if (!Number.isSafeInteger(rewardId) || rewardId <= 0) {
    return sendError(res, 'Некорректный номер награды.');
  }

  const { data, error } = await db
    .from('referral_campaign_rewards')
    .update({
      status: 'paid',
      paid_at: new Date().toISOString()
    })
    .eq('id', rewardId)
    .eq('status', 'requested')
    .select('id, referrer_telegram_id, amount')
    .maybeSingle();

  if (error) {
    console.error('Ошибка подтверждения реферала:', error.message);
    return sendError(res, 'Не удалось подтвердить награду.', 500);
  }

  if (!data) {
    return sendError(
      res,
      'Заявка не найдена или уже отмечена выданной.'
    );
  }

  try {
    await bot.sendMessage(
      Number(data.referrer_telegram_id),
      '🎉 РЕФЕРАЛЬНАЯ НАГРАДА ВЫДАНА!\n\n' +
      `💰 ${formatNumber(data.amount)} виртов\n\n` +
      'Администратор подтвердил выдачу в игре. Спасибо, что приглашаешь друзей в TRUE STORE! 🖤'
    );
  } catch (notifyError) {
    console.error(
      'Не удалось уведомить о выплате реферала:',
      notifyError.message
    );
  }

  res.json({ ok: true, reward: data });
});

// Закрытие оплаченного заказа после выдачи виртов.
app.post('/api/admin/close-order', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const orderId = Number(req.body?.orderId);

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return sendError(res, 'Некорректный номер заказа.');
  }

  const { data, error } = await db
    .from('orders')
    .update({ fulfillment_status: 'closed' })
    .eq('id', orderId)
    .eq('order_type', 'currency')
    .eq('status', 'paid')
    .eq('fulfillment_status', 'waiting')
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('Ошибка закрытия заказа:', error.message);
    return sendError(res, 'Не удалось подтвердить выдачу.', 500);
  }

  if (!data) {
    return sendError(
      res,
      'Заказ не найден, ещё не оплачен или уже закрыт.'
    );
  }

  const { data: order, error: readError } = await db
    .from('orders')
    .select('telegram_user_id, amount')
    .eq('id', orderId)
    .maybeSingle();

  if (!readError && order?.telegram_user_id) {
    try {
      await bot.sendMessage(
        Number(order.telegram_user_id),
        '✅ Твой заказ закрыт!\n\n' +
        `📦 Заказ №${orderId}\n` +
        `💰 ${formatNumber(order.amount)} виртов\n\n` +
        'Администратор подтвердил выдачу. Спасибо за покупку в TRUE STORE! 🖤'
      );
    } catch (error) {
      console.error('Не удалось уведомить покупателя:', error.message);
    }
  }

  res.json({ ok: true });
});

// Проверка платежа перед оплатой.
bot.on('pre_checkout_query', async query => {
  try {
    const match = String(query.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Некорректный заказ.'
      });
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(query.from.id)) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Заказ создан для другого аккаунта.'
      });
    }

    const { data: order, error } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    const expectedStars = order ? calculateStars(order.amount) : null;

    if (
      error ||
      !order ||
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      order.status !== 'pending' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      query.currency !== 'XTR' ||
      Number(query.total_amount) !== expectedStars
    ) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Не удалось подтвердить заказ. Создай новый.'
      });
    }

    await bot.answerPreCheckoutQuery(query.id, true);
  } catch (error) {
    console.error('Ошибка pre-checkout:', error.message);

    try {
      await bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Временная ошибка. Попробуй позже.'
      });
    } catch (_) {}
  }
});

// Обработка успешной оплаты.
bot.on('message', async msg => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = String(payment.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      console.error('Неизвестный payload успешного платежа.');
      return;
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(msg.from.id)) {
      console.error('ID пользователя платежа не совпадает.');
      return;
    }

    const { data: order, error } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    const expectedStars = order ? calculateStars(order.amount) : null;

    if (
      error ||
      !order ||
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      payment.currency !== 'XTR' ||
      Number(payment.total_amount) !== expectedStars
    ) {
      console.error('Проверка успешного платежа не пройдена.');
      return;
    }

    const { data: result, error: rpcError } = await db.rpc(
      'process_stars_order',
      {
        p_order_id: orderId,
        p_telegram_id: Number(telegramId),
        p_charge_id: payment.telegram_payment_charge_id
      }
    );

    if (rpcError) {
      console.error('Ошибка обработки оплаты:', rpcError.message);

      await bot.sendMessage(
        msg.chat.id,
        `Оплата получена, но возникла ошибка обработки. Обратись в поддержку. Заказ №${orderId}.`
      );
      return;
    }

    if (!result?.ok) {
      console.error('RPC не подтвердил обработку:', result);

      await bot.sendMessage(
        msg.chat.id,
        `Не удалось подтвердить обработку. Обратись в поддержку. Заказ №${orderId}.`
      );
      return;
    }

    if (result.already_paid) {
      await bot.sendMessage(
        msg.chat.id,
        `Заказ №${orderId} уже обработан. Повторного зачисления не требуется.`
      );
      return;
    }

    await bot.sendMessage(
      msg.chat.id,
      '✅ Оплата прошла успешно!\n\n' +
      `📦 Заказ №${orderId}\n` +
      `💰 ${formatNumber(result.credited || order.amount)} виртов\n\n` +
      '⏳ Деньги скоро начислятся. Ожидай выдачи от администратора.\n' +
      'Статус можно посмотреть в разделе «Мои заказы».'
    );

    const { data: details } = await db
      .from('orders')
      .select('game_nickname, game_server, game_bank_account')
      .eq('id', orderId)
      .maybeSingle();

    await bot.sendMessage(
      ADMIN_ID,
      '🛒 НОВЫЙ ОПЛАЧЕННЫЙ ЗАКАЗ TRUE STORE\n\n' +
      `📦 Заказ: №${orderId}\n` +
      `🆔 Telegram ID: ${telegramId}\n` +
      `💰 Сумма: ${formatNumber(order.amount)} виртов\n` +
      `⭐ Оплата: ${expectedStars} Stars\n\n` +
      `👤 Ник: ${details?.game_nickname || 'не указан'}\n` +
      `🌐 Сервер: ${details?.game_server || 'не указан'}\n` +
      `🏦 Банковский счёт: ${details?.game_bank_account || 'не указан'}\n\n` +
      'Передай вирты покупателю, затем подтверди выдачу в админке сайта.'
    );
  } catch (error) {
    console.error('Ошибка обработки оплаты:', error.message);
  }
});

bot.on('polling_error', error => {
  console.error('Telegram polling:', error.message);
});

// Сначала запускаем веб-сервер Render.
const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);

  bot.startPolling()
    .then(() => {
      console.log('Telegram-бот запущен');
    })
    .catch(error => {
      console.error('Ошибка запуска Telegram-бота:', error.message);
    });
});

server.on('error', error => {
  console.error('Ошибка веб-сервера:', error);
});
