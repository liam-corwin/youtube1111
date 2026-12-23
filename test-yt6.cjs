const yts = require('yt-search');
yts({ list: 'UUzpcFgJFL6VhOfNuUl21GwA' }).then(res => { // UU instead of UC for uploads playlist
    console.log(res.videos.slice(0, 2).map(v => v.title));
}).catch(console.error);
