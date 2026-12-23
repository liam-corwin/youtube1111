const Parser = require('rss-parser');
const parser = new Parser();
parser.parseURL('https://www.youtube.com/feeds/videos.xml?channel_id=UCzpcFgJFL6VhOfNuUl21GwA').then(feed => {
    console.log(feed.items.map(i => i.title));
}).catch(console.error);
