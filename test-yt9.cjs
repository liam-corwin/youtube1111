const yts = require('yt-search');
yts({ query: 'Tazura officiel', category: 'video' }).then((r) => {
    console.log(r.videos.slice(0, 3).map(v => v.title));
}).catch(console.error);
