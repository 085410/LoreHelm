const mongoose = require('mongoose');
const { createModels } = require('@lorehelm/data-schemas');
const models = createModels(mongoose);

module.exports = { ...models };
