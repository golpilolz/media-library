<?php

namespace Golpilolz\MediaLibrary\DependencyInjection;

use Symfony\Component\AssetMapper\AssetMapperInterface;
use Symfony\Component\Config\FileLocator;
use Symfony\Component\DependencyInjection\ContainerBuilder;
use Symfony\Component\DependencyInjection\Extension\Extension;
use Symfony\Component\DependencyInjection\Extension\PrependExtensionInterface;
use Symfony\Component\DependencyInjection\Loader;

class GolpilolzMediaLibraryExtension extends Extension implements PrependExtensionInterface
{
    public function prepend(ContainerBuilder $container): void
    {
        // Register the Dropzone form theme if TwigBundle is available
        $bundles = $container->getParameter('kernel.bundles');

        if (isset($bundles['TwigBundle'])) {
            $container->prependExtensionConfig('twig', [
                'form_themes' => [
                    '@GolpilolzMediaLibrary/Form/golpilolz_media_library_single_widget.html.twig'
                ]
            ]);
        }

        $assetPaths = [__DIR__ . '/../../assets/dist' => '@golpilolz/media-library'];

        if ($container->hasExtension('asset_mapper')) {
            // Symfony 8.2+: AssetMapperBundle owns the config (framework.asset_mapper is only an alias)
            $container->prependExtensionConfig('asset_mapper', ['paths' => $assetPaths]);
        } elseif ($this->isAssetMapperAvailable($container)) {
            // Symfony 7.4 - 8.1: configured under FrameworkBundle
            $container->prependExtensionConfig('framework', ['asset_mapper' => ['paths' => $assetPaths]]);
        }
    }

    /**
     * {@inheritdoc}
     */
    public function load(array $configs, ContainerBuilder $container): void
    {
        $configuration = new Configuration();
        $config = $this->processConfiguration($configuration, $configs);

        $loader = new Loader\YamlFileLoader($container, new FileLocator(__DIR__ . '/../../config'));
        $loader->load('services.yaml');

        foreach ($config as $key => $value) {
            $container->setParameter('golpilolz_medialibrary.' . $key, $value);
        }
        foreach ($config['security'] as $key => $value) {
            $container->setParameter('golpilolz_medialibrary.security.' . $key, $value);
        }
    }

    private function isAssetMapperAvailable(ContainerBuilder $container): bool
    {
        if (!interface_exists(AssetMapperInterface::class)) {
            return false;
        }

        // check that FrameworkBundle 6.3 or higher is installed
        $bundlesMetadata = $container->getParameter('kernel.bundles_metadata');
        if (!isset($bundlesMetadata['FrameworkBundle'])) {
            return false;
        }

        return is_file($bundlesMetadata['FrameworkBundle']['path'] . '/Resources/config/asset_mapper.php');
    }
}
