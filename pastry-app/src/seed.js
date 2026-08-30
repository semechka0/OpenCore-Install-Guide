/**
 * Демо-данные: справочники, техкарты и несколько проведённых документов.
 * Запуск: npm run seed   (или npm run reset — с очисткой базы)
 */
import { existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, setDb } from './db.js';
import { createUser } from './auth.js';
import * as cat from './catalog.js';
import * as ops from './operations.js';
import { ensureDefaults } from './api.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const RAW = [
  // name, unit, category, ₽/ед, срок(ч), мин.остаток, фасовка, закупка на старте
  ['Мука пшеничная в/с', 'г', 'Бакалея', 0.055, 8760, 5000, 5000, 25000],
  ['Сахар', 'г', 'Бакалея', 0.075, 8760, 5000, 5000, 25000],
  ['Сахарная пудра', 'г', 'Бакалея', 0.11, 8760, 1000, 1000, 4000],
  ['Крахмал кукурузный', 'г', 'Бакалея', 0.12, 8760, 500, 1000, 2000],
  ['Какао-порошок', 'г', 'Бакалея', 0.75, 8760, 500, 1000, 2000],
  ['Разрыхлитель', 'г', 'Бакалея', 0.6, 8760, 200, 500, 500],
  ['Соль', 'г', 'Бакалея', 0.03, 8760, 500, 1000, 1000],
  ['Желатин листовой', 'г', 'Бакалея', 1.2, 8760, 200, 500, 500],
  ['Мука миндальная', 'г', 'Бакалея', 1.3, 4380, 500, 1000, 1000],
  ['Шоколад тёмный 54%', 'г', 'Шоколад', 0.9, 8760, 2000, 2500, 5000],
  ['Масло сливочное 82,5%', 'г', 'Молочка', 0.85, 720, 3000, 5000, 10000],
  ['Сливки 33%', 'мл', 'Молочка', 0.45, 240, 2000, 1000, 6000],
  ['Молоко 3,2%', 'мл', 'Молочка', 0.09, 240, 2000, 1000, 6000],
  ['Сыр творожный', 'г', 'Молочка', 0.65, 480, 3000, 2000, 8000],
  ['Яйцо куриное С1', 'шт', 'Яйцо', 12, 480, 60, 30, 180],
  ['Клубника замороженная', 'г', 'Ягоды и фрукты', 0.35, 4380, 2000, 1000, 5000],
  ['Ванильный экстракт', 'мл', 'Ароматика', 4.5, 8760, 100, 100, 500],
  ['Вода питьевая', 'мл', 'Прочее', 0.0001, null, 0, null, 20000]
];

const SEMI = [
  ['Бисквит шоколадный', 'г', 72, 1000],
  ['Крем чиз', 'г', 48, 1000],
  ['Ганаш тёмный', 'г', 120, 1000],
  ['Крем патисьер', 'г', 24, 1000],
  ['Компоте клубничное', 'г', 72, 1000],
  ['Сироп для пропитки', 'мл', 168, 1000],
  ['Заварное тесто', 'г', 12, 1000],
  ['Песочное тесто', 'г', 72, 1000]
];

const PRODUCTS = [
  // name, unit, срок(ч), мин, цель, цена продажи
  ['Торт «Шоколадный» 1,6 кг', 'шт', 72, 1, 3, 3200],
  ['Чизкейк Нью-Йорк 1,4 кг', 'шт', 96, 1, 3, 2800],
  ['Эклер с ганашем', 'шт', 24, 6, 24, 260],
  ['Тарт клубничный', 'шт', 48, 2, 6, 690]
];

const RECIPES = {
  'Бисквит шоколадный': { output: 1000, loss: 5, lines: [
    ['Яйцо куриное С1', 6], ['Сахар', 300], ['Мука пшеничная в/с', 220],
    ['Какао-порошок', 60], ['Разрыхлитель', 8], ['Масло сливочное 82,5%', 80]
  ], instructions: 'Яйца с сахаром взбить до пышной массы, ввести просеянные сухие, в конце — растопленное масло. 175 °C, 30–35 мин.' },
  'Крем чиз': { output: 1000, loss: 2, lines: [
    ['Сыр творожный', 600], ['Сливки 33%', 250], ['Сахарная пудра', 150]
  ], instructions: 'Холодный сыр взбить с пудрой, тонкой струёй ввести холодные сливки. Не перебить.' },
  'Ганаш тёмный': { output: 1000, loss: 3, lines: [
    ['Шоколад тёмный 54%', 500], ['Сливки 33%', 400], ['Масло сливочное 82,5%', 100]
  ], instructions: 'Сливки довести до 80 °C, залить шоколад, пробить блендером, в конце ввести масло при 35 °C.' },
  'Крем патисьер': { output: 1000, loss: 4, lines: [
    ['Молоко 3,2%', 600], ['Яйцо куриное С1', 3], ['Сахар', 150],
    ['Крахмал кукурузный', 60], ['Масло сливочное 82,5%', 60], ['Ванильный экстракт', 5]
  ], instructions: 'Заварить до загустения, пробить, охладить на контакт до +4 °C.' },
  'Компоте клубничное': { output: 1000, loss: 8, lines: [
    ['Клубника замороженная', 800], ['Сахар', 150], ['Крахмал кукурузный', 40], ['Желатин листовой', 10]
  ], instructions: 'Пюрировать, уварить с сахаром и крахмалом, ввести замоченный желатин при 60 °C.' },
  'Сироп для пропитки': { output: 1000, loss: 2, lines: [
    ['Вода питьевая', 600], ['Сахар', 400]
  ], instructions: 'Довести до кипения, остудить.' },
  'Заварное тесто': { output: 1000, loss: 6, lines: [
    ['Вода питьевая', 250], ['Масло сливочное 82,5%', 200], ['Мука пшеничная в/с', 250],
    ['Яйцо куриное С1', 8], ['Соль', 5]
  ], instructions: 'Заварить муку, подсушить массу, ввести яйца до нужной консистенции.' },
  'Песочное тесто': { output: 1000, loss: 5, lines: [
    ['Мука пшеничная в/с', 500], ['Масло сливочное 82,5%', 250], ['Сахарная пудра', 150],
    ['Яйцо куриное С1', 2], ['Соль', 3]
  ], instructions: 'Песочный метод, отдых в холоде 2 часа.' },
  'Торт «Шоколадный» 1,6 кг': { output: 1, loss: 0, lines: [
    ['Бисквит шоколадный', 700], ['Ганаш тёмный', 500], ['Крем чиз', 300], ['Сироп для пропитки', 100]
  ], instructions: 'Сборка в кольце 20 см, стабилизация 6 часов, покрытие ганашем.' },
  'Чизкейк Нью-Йорк 1,4 кг': { output: 1, loss: 0, lines: [
    ['Сыр творожный', 800], ['Сахар', 180], ['Яйцо куриное С1', 4], ['Сливки 33%', 120],
    ['Крахмал кукурузный', 30], ['Песочное тесто', 200], ['Ванильный экстракт', 5]
  ], instructions: 'Основа 170 °C 12 мин, начинка на водяной бане 150 °C 60 мин, стабилизация ночь.' },
  'Эклер с ганашем': { output: 10, loss: 0, lines: [
    ['Заварное тесто', 450], ['Крем патисьер', 400], ['Ганаш тёмный', 150]
  ], instructions: 'Отсадка 12 см, выпечка 180 °C 35 мин, наполнение после полного остывания.' },
  'Тарт клубничный': { output: 1, loss: 0, lines: [
    ['Песочное тесто', 250], ['Крем патисьер', 300], ['Компоте клубничное', 200], ['Клубника замороженная', 100]
  ], instructions: 'Слепая выпечка основы, сборка в день продажи.' }
};

function daysAgo(n) {
  return new Date(Date.now() - n * 86400_000).toISOString().slice(0, 19).replace('T', ' ');
}

export function seed(db) {
  ensureDefaults(db);
  const chef = createUser(db, { name: 'Шеф-кондитер', role: 'admin', pin: '1111' });
  const sous = createUser(db, { name: 'Су-шеф', role: 'manager', pin: '2222' });
  const cook = createUser(db, { name: 'Кондитер', role: 'cook', pin: '3333' });

  const supplier = cat.saveSupplier(db, chef, null, { name: 'ООО «Бакалея-Опт»', phone: '+7 900 000-00-00' });
  cat.saveSupplier(db, chef, null, { name: 'Молочный дом', phone: '+7 900 111-11-11' });

  const loc = Object.fromEntries(cat.listLocations(db).map(l => [l.name, l.id]));
  const byName = {};

  for (const [name, unit, category, cost, shelf, min, pack] of RAW) {
    byName[name] = cat.createItem(db, chef, {
      name, unit, kind: 'raw', category, lastCost: cost, shelfLifeH: shelf,
      minStock: min, packSize: pack
    }).id;
  }
  for (const [name, unit, shelf, par] of SEMI) {
    byName[name] = cat.createItem(db, chef, {
      name, unit, kind: 'semi', category: 'Полуфабрикаты', shelfLifeH: shelf, parStock: par, minStock: par / 4
    }).id;
  }
  for (const [name, unit, shelf, min, par, price] of PRODUCTS) {
    byName[name] = cat.createItem(db, chef, {
      name, unit, kind: 'product', category: 'Витрина', shelfLifeH: shelf,
      minStock: min, parStock: par, salePrice: price
    }).id;
  }

  for (const [name, r] of Object.entries(RECIPES)) {
    cat.saveRecipe(db, chef, byName[name], {
      outputQty: r.output, lossPct: r.loss, instructions: r.instructions,
      lines: r.lines.map(([n, qty]) => ({ itemId: byName[n], qty }))
    });
  }

  // Приход сырья на склад.
  ops.createReceipt(db, sous, {
    date: daysAgo(3), locationId: loc['Склад'], supplierId: supplier.id, comment: 'Стартовая поставка',
    lines: RAW.map(([name, , , cost, , , , qty]) => ({ itemId: byName[name], qty, unitCost: cost }))
  });

  // Заготовка ПФ и сборка изделий.
  const produce = (name, batches, output, user = cook, date = daysAgo(1)) => {
    const preview = ops.productionPreview(db, byName[name], batches, loc['Склад']);
    const isProduct = db.prepare('SELECT kind FROM items WHERE id = ?').get(byName[name]).kind === 'product';
    return ops.createProduction(db, user, {
      date, itemId: byName[name], batches,
      locationId: loc['Склад'], destLocationId: isProduct ? loc['Цех'] : loc['Склад'],
      expectedQty: preview.expectedQty, outputQty: output,
      components: preview.components.map(c => ({ itemId: c.itemId, qty: c.qty }))
    });
  };

  produce('Бисквит шоколадный', 2, 1880);   // −1,05 % — в допуске
  produce('Ганаш тёмный', 2, 1880);         // −3,1 %
  produce('Крем чиз', 1, 990);
  produce('Крем патисьер', 2, 1860);
  produce('Песочное тесто', 2, 1900);
  produce('Заварное тесто', 2, 1800);
  produce('Компоте клубничное', 1, 850);    // −7,6 % — вне допуска, попадёт в отчёт
  produce('Сироп для пропитки', 1, 980);
  produce('Торт «Шоколадный» 1,6 кг', 2, 2, sous, daysAgo(1));
  produce('Чизкейк Нью-Йорк 1,4 кг', 1, 1, sous, daysAgo(1));
  produce('Эклер с ганашем', 2, 19, cook, daysAgo(0));
  produce('Тарт клубничный', 3, 3, cook, daysAgo(0));

  // Часть изделий выставлена на витрину.
  ops.createTransfer(db, sous, {
    date: daysAgo(0), locationId: loc['Цех'], destLocationId: loc['Витрина'],
    comment: 'Выкладка на витрину',
    lines: [
      { itemId: byName['Торт «Шоколадный» 1,6 кг'], qty: 1 },
      { itemId: byName['Эклер с ганашем'], qty: 12 },
      { itemId: byName['Тарт клубничный'], qty: 3 }
    ]
  });

  ops.createSale(db, sous, {
    date: daysAgo(0), locationId: loc['Витрина'], comment: 'Продажи за день',
    lines: [
      { itemId: byName['Эклер с ганашем'], qty: 7 },
      { itemId: byName['Тарт клубничный'], qty: 2 }
    ]
  });

  ops.createWriteoff(db, cook, {
    date: daysAgo(0), locationId: loc['Цех'], reason: 'Брак',
    comment: 'Треснула поверхность при выпечке',
    lines: [{ itemId: byName['Эклер с ганашем'], qty: 1, note: 'Деформация' }]
  });

  return { users: [chef, sous, cook], locations: loc, items: byName };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.env.PASTRY_DB || resolve(ROOT, 'data', 'pastry.db');
  if (process.argv.includes('--reset')) {
    for (const f of [file, file + '-wal', file + '-shm']) if (existsSync(f)) rmSync(f);
    console.log('База очищена.');
  }
  const db = setDb(openDb(file));
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) {
    console.error('В базе уже есть пользователи. Используйте npm run reset, чтобы пересоздать демо-данные.');
    process.exit(1);
  }
  seed(db);
  console.log('Демо-данные загружены. Входы:');
  console.log('  Шеф-кондитер — PIN 1111 (все права)');
  console.log('  Су-шеф       — PIN 2222 (операции, отчёты, закупки)');
  console.log('  Кондитер     — PIN 3333 (производство и списание, без цен)');
}
