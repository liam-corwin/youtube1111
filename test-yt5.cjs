const yts = require('yt-search');
yts({ query: '@Tazura_officiel', category: 'channel' }).then((r) => {
    console.log(r.channels[0]);
}).catch(console.error);
