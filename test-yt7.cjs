const ytpl = require('ytpl');
ytpl('UUzpcFgJFL6VhOfNuUl21GwA', { limit: 5 }).then(res => {
    console.log(res.items.map(v => v.title));
}).catch(console.error);
