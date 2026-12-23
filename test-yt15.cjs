const https = require('https');

function fetchChannelVideos(channelId) {
    return new Promise((resolve, reject) => {
        https.get(`https://www.youtube.com/${channelId}/videos`, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                const match = data.match(/var ytInitialData = ({.*?});/);
                if (match) {
                    try {
                        const parsed = JSON.parse(match[1]);
                        const tabs = parsed.contents?.twoColumnBrowseResultsRenderer?.tabs;
                        const videosTab = tabs?.find(t => t.tabRenderer?.title === 'Videos');
                        const items = videosTab?.tabRenderer?.content?.richGridRenderer?.contents;
                        const videos = [];
                        if (items) {
                            items.forEach(i => {
                                const videoRenderer = i.richItemRenderer?.content?.videoRenderer;
                                if (videoRenderer) {
                                    videos.push({
                                        id: videoRenderer.videoId,
                                        title: videoRenderer.title?.runs[0]?.text
                                    });
                                }
                            });
                        }
                        resolve(videos);
                    } catch(e) {
                        reject(e);
                    }
                } else {
                    reject(new Error("ytInitialData not found"));
                }
            });
        }).on('error', reject);
    });
}

fetchChannelVideos('@Tazura_officiel').then(v => {
    console.log(v.length, v.slice(0,2));
}).catch(console.error);
