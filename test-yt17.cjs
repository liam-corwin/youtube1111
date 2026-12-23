const https = require('https');

function fetchChannelVideos(channelUrl) {
    return new Promise((resolve, reject) => {
        const url = channelUrl.endsWith('/videos') ? channelUrl : `${channelUrl}/videos`;
        https.get(url, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                const match = data.match(/var ytInitialData = ({.*?});/);
                if (match) {
                    try {
                        const parsed = JSON.parse(match[1]);
                        const tabs = parsed.contents?.twoColumnBrowseResultsRenderer?.tabs;
                        const videosTab = tabs?.find(t => t.tabRenderer?.title === 'Videos' || t.tabRenderer?.selected);
                        const items = videosTab?.tabRenderer?.content?.richGridRenderer?.contents;
                        const videos = [];
                        if (items) {
                            items.forEach(i => {
                                // Old format
                                const videoRenderer = i.richItemRenderer?.content?.videoRenderer;
                                if (videoRenderer) {
                                    videos.push({
                                        id: videoRenderer.videoId,
                                        title: videoRenderer.title?.runs[0]?.text,
                                        url: `https://youtube.com/watch?v=${videoRenderer.videoId}`
                                    });
                                }
                                
                                // New format
                                const lockupViewModel = i.richItemRenderer?.content?.lockupViewModel;
                                if (lockupViewModel) {
                                    const videoId = lockupViewModel.contentId; 
                                    const title = lockupViewModel.metadata?.lockupMetadataViewModel?.title?.content;
                                    if (videoId && title) {
                                        videos.push({
                                            id: videoId,
                                            title: title,
                                            url: `https://youtube.com/watch?v=${videoId}`
                                        });
                                    }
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

fetchChannelVideos('https://www.youtube.com/@Tazura_officiel').then(v => {
    console.log(`Found ${v.length} videos`);
    console.log(v.slice(0, 3));
}).catch(console.error);
