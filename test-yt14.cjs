const yts = require('yt-search');
yts({ query: 'https://www.youtube.com/@Tazura_officiel/videos' }).then(r => {
   const channels = r.channels;
   console.log("Channels:", channels.map(c => c.id));
}).catch(console.error);
