import { presentationAssetIds, type RolePresentation } from '@xinyuzhou/contracts/role-presentation';
import { semanticAssetIds } from '@xinyuzhou/contracts/semantic-prose';
export interface ImageContent {
    imageId?: string;
    artwork?: {
        avatar?: {
            imageId?: string;
        };
    };
    backgroundImageId?: string;
    presentation?: RolePresentation;
    opening?: string;
    cast?: {
        content: ImageContent;
    }[];
    stories?: Pick<ImageContent, 'backgroundImageId' | 'presentation' | 'opening'>[];
}
export const imageIds = (content: ImageContent | null | undefined): string[] => [...new Set([
        content?.imageId, content?.artwork?.avatar?.imageId, content?.backgroundImageId,
        ...presentationAssetIds(content?.presentation),
        ...(content?.presentation?.runtime === 'isolated'
            ? presentationAssetIds({ version: 2, runtime: 'isolated', showcase: content?.opening || '' })
            : content?.presentation?.version === 2 ? semanticAssetIds(content?.opening || '') : []),
        ...(content?.cast || []).flatMap(x => imageIds(x.content)),
        ...(content?.stories || []).flatMap(story => imageIds({ backgroundImageId: story.backgroundImageId, presentation: story.presentation, opening: story.opening })),
    ].filter((value): value is string => Boolean(value)))];
